import { XMLParser } from "fast-xml-parser";

export const CORE_NS = "http://starrhealth.example/core/v1";
const SOAP_NS = "http://schemas.xmlsoap.org/soap/envelope/";

export type CoreOperation = "Login" | "GetPolicy" | "SubmitClaimDecision" | "GetClaimStatus";

export type CoreErrorCode = "SESSION_EXPIRED" | "POLICY_NOT_FOUND" | "INVALID_REQUEST" | "SYSTEM_BUSY" | (string & {});

export type SoapFields = Record<string, string | number | null | undefined>;

// Parsed response body element: every leaf is a string, nested elements are objects.
export type SoapNode = { [key: string]: string | SoapNode | SoapNode[] | string[] };

const RETRYABLE_CODES = new Set<string>(["SYSTEM_BUSY", "SESSION_EXPIRED"]);

export class CoreFault extends Error {
  readonly code: CoreErrorCode;
  readonly faultcode: string;
  readonly faultstring: string;
  readonly httpStatus: number;
  readonly retryable: boolean;

  constructor(opts: { code: CoreErrorCode; faultcode: string; faultstring: string; httpStatus: number; operation: CoreOperation }) {
    super(`core ${opts.operation} fault ${opts.code}: ${opts.faultstring}`);
    this.name = "CoreFault";
    this.code = opts.code;
    this.faultcode = opts.faultcode;
    this.faultstring = opts.faultstring;
    this.httpStatus = opts.httpStatus;
    // A fault without a known code is treated as retryable only when the server blamed itself.
    this.retryable = RETRYABLE_CODES.has(opts.code) || (!opts.code && /Server/i.test(opts.faultcode));
  }
}

export type TransportErrorKind = "timeout" | "network" | "http" | "parse";

export class CoreTransportError extends Error {
  readonly kind: TransportErrorKind;
  readonly httpStatus: number | null;
  readonly retryable: boolean;

  constructor(kind: TransportErrorKind, message: string, httpStatus: number | null = null, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "CoreTransportError";
    this.kind = kind;
    this.httpStatus = httpStatus;
    this.retryable = kind === "timeout" || kind === "network" || (kind === "http" && (httpStatus ?? 0) >= 500) || kind === "parse";
  }
}

export function isRetryable(err: unknown): boolean {
  if (err instanceof CoreFault || err instanceof CoreTransportError) return err.retryable;
  return false;
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // XML 1.0 forbids most control characters even when escaped.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

export function buildEnvelope(operation: CoreOperation, fields: SoapFields): string {
  const body = Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => (v === null ? `<c:${k}/>` : `<c:${k}>${escapeXml(String(v))}</c:${k}>`))
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soap:Envelope xmlns:soap="${SOAP_NS}" xmlns:c="${CORE_NS}">` +
    `<soap:Body><c:${operation}>${body}</c:${operation}></soap:Body></soap:Envelope>`
  );
}

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: true,
  // Keep every value as a string: session tokens and amounts must not be coerced to numbers.
  parseTagValue: false,
  trimValues: true,
  // The core never sends entities or a DTD; refusing them removes the entity-expansion surface.
  processEntities: false,
});

export const MAX_RESPONSE_BYTES = 1_000_000;

const asText = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : typeof v === "object" ? "" : String(v));

export function parseEnvelope(operation: CoreOperation, xml: string, httpStatus: number): SoapNode {
  if (/<!DOCTYPE/i.test(xml)) {
    throw new CoreTransportError("parse", `core ${operation}: response contains a DOCTYPE (HTTP ${httpStatus}); refused`, httpStatus);
  }
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch (err) {
    throw new CoreTransportError("parse", `core ${operation}: unparseable response (HTTP ${httpStatus})`, httpStatus, { cause: err });
  }
  const body = (doc?.Envelope as Record<string, unknown> | undefined)?.Body as Record<string, unknown> | undefined;
  if (!body || typeof body !== "object") {
    throw new CoreTransportError(
      httpStatus >= 400 ? "http" : "parse",
      // The body is left out on purpose: it can carry member data, and this message is logged and stored.
      `core ${operation}: HTTP ${httpStatus} without a SOAP body (${xml.length} chars)`,
      httpStatus,
    );
  }
  const fault = body.Fault as Record<string, unknown> | undefined;
  if (fault) {
    const detail = fault.detail as Record<string, unknown> | undefined;
    throw new CoreFault({
      operation,
      code: asText(detail?.ErrorCode),
      faultcode: asText(fault.faultcode),
      faultstring: asText(fault.faultstring),
      httpStatus,
    });
  }
  const response = body[`${operation}Response`];
  if (response === undefined) {
    throw new CoreTransportError("parse", `core ${operation}: missing ${operation}Response element`, httpStatus);
  }
  return (typeof response === "object" && response !== null ? response : {}) as SoapNode;
}

export type TransportOptions = { url: string; timeoutMs: number; fetch?: typeof fetch };

export async function soapRequest(operation: CoreOperation, fields: SoapFields, opts: TransportOptions): Promise<SoapNode> {
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  let text: string;
  try {
    res = await doFetch(opts.url, {
      method: "POST",
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        SOAPAction: `"${CORE_NS}/${operation}"`,
      },
      body: buildEnvelope(operation, fields),
      signal: AbortSignal.timeout(opts.timeoutMs),
    });
    text = await readCapped(res, MAX_RESPONSE_BYTES);
  } catch (err) {
    if (err instanceof CoreTransportError) throw err;
    const name = (err as { name?: string })?.name;
    if (name === "TimeoutError" || name === "AbortError") {
      throw new CoreTransportError("timeout", `core ${operation}: timed out after ${opts.timeoutMs} ms`, null, { cause: err });
    }
    throw new CoreTransportError("network", `core ${operation}: ${(err as Error)?.message ?? String(err)}`, null, { cause: err });
  }
  return parseEnvelope(operation, text, res.status);
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? NaN);
  const tooLarge = () => new CoreTransportError("parse", `core response exceeds ${maxBytes} bytes (HTTP ${res.status})`, res.status);
  if (declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const text = (node: SoapNode | undefined, key: string): string => asText(node?.[key]);

export const child = (node: SoapNode | undefined, key: string): SoapNode | undefined => {
  const v = node?.[key];
  return v && typeof v === "object" && !Array.isArray(v) ? (v as SoapNode) : undefined;
};

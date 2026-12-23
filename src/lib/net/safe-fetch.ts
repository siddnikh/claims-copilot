import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isPublicAddress } from "@/lib/net/ip";

export type SafeFetchErrorCode =
  | "bad_url"
  | "blocked_scheme"
  | "blocked_address"
  | "dns"
  | "too_many_redirects"
  | "too_large"
  | "http"
  | "network"
  | "timeout";

// Messages never contain the URL or the resolved address: they end up in claim errors and audit rows.
export class SafeFetchError extends Error {
  constructor(
    message: string,
    readonly code: SafeFetchErrorCode,
    readonly retryable: boolean,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "SafeFetchError";
  }
}

export type SafeFetchOptions = {
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
  // Skips the address check entirely. Defaults to SAFE_FETCH_ALLOW_PRIVATE=true outside production.
  allowPrivate?: boolean;
  // Lets one specific non-public address through (tests serve from 127.0.0.1 and still exercise the block list).
  allowAddress?: (ip: string) => boolean;
  resolve?: (hostname: string) => Promise<string[]>;
};

export type SafeFetchResult = { status: number; contentType: string | null; bytes: Uint8Array; url: string };

export function privateFetchAllowed() {
  return process.env.SAFE_FETCH_ALLOW_PRIVATE === "true" && process.env.NODE_ENV !== "production";
}

const defaultResolve = async (hostname: string) => (await lookup(hostname, { all: true, verbatim: true })).map((a) => a.address);

export function checkUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError("invalid file URL", "bad_url", false);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new SafeFetchError(`scheme ${url.protocol} is not allowed`, "blocked_scheme", false);
  if (url.username || url.password) throw new SafeFetchError("credentials in file URLs are not allowed", "bad_url", false);
  if (!url.hostname) throw new SafeFetchError("file URL has no host", "bad_url", false);
  return url;
}

// Resolves once and returns the single address the request will connect to, so a second DNS answer cannot differ.
export async function pinAddress(url: URL, opts: Pick<SafeFetchOptions, "allowPrivate" | "allowAddress" | "resolve"> = {}): Promise<string> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = await (opts.resolve ?? defaultResolve)(host);
    } catch {
      throw new SafeFetchError("file host did not resolve", "dns", true);
    }
    if (!addresses.length) throw new SafeFetchError("file host did not resolve", "dns", true);
  }
  const allowPrivate = opts.allowPrivate ?? privateFetchAllowed();
  // Every answer must be public: a mixed answer is how rebinding attacks pick the private one later.
  if (!allowPrivate && addresses.some((ip) => !isPublicAddress(ip) && !opts.allowAddress?.(ip))) {
    throw new SafeFetchError("file host resolves to a private or reserved address", "blocked_address", false);
  }
  return addresses[0];
}

type Hop = { status: number; location: string | null; contentType: string | null; bytes: Uint8Array | null };

function requestOnce(url: URL, address: string, maxBytes: number, deadline: number): Promise<Hop> {
  const secure = url.protocol === "https:";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return new Promise<Hop>((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new SafeFetchError("file download timed out", "timeout", true));
    const req = (secure ? https : http).request({
      host: address,
      port: url.port || (secure ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: "GET",
      agent: false,
      // TLS is verified against the original hostname, not the pinned IP.
      servername: secure && !isIP(host) ? host : undefined,
      headers: { host: url.host, "accept-encoding": "identity", "user-agent": "claims-copilot-ingest/1", accept: "*/*" },
    });
    const timer = setTimeout(() => req.destroy(new SafeFetchError("file download timed out", "timeout", true)), remaining);
    const fail = (err: unknown) => {
      clearTimeout(timer);
      reject(err instanceof SafeFetchError ? err : new SafeFetchError("file download failed (network)", "network", true));
    };
    req.on("error", fail);
    req.on("response", (res) => {
      const status = res.statusCode ?? 0;
      const header = (name: string) => {
        const v = res.headers[name];
        return (Array.isArray(v) ? v[0] : v) ?? null;
      };
      if (status >= 300 && status < 400 && header("location")) {
        res.resume();
        clearTimeout(timer);
        return resolve({ status, location: header("location"), contentType: null, bytes: null });
      }
      if (status < 200 || status >= 300) {
        res.resume();
        clearTimeout(timer);
        return resolve({ status, location: null, contentType: null, bytes: null });
      }
      const declared = Number(header("content-length") ?? NaN);
      if (Number.isFinite(declared) && declared > maxBytes) {
        req.destroy();
        return fail(new SafeFetchError(`file is larger than ${maxBytes} bytes`, "too_large", false));
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          req.destroy();
          return fail(new SafeFetchError(`file is larger than ${maxBytes} bytes`, "too_large", false));
        }
        chunks.push(chunk);
      });
      res.on("error", fail);
      res.on("end", () => {
        clearTimeout(timer);
        if (size > maxBytes) return;
        resolve({ status, location: null, contentType: header("content-type"), bytes: new Uint8Array(Buffer.concat(chunks)) });
      });
    });
    req.end();
  });
}

// GET for untrusted URLs: http(s) only, public addresses only (checked on every redirect hop), pinned DNS, byte cap.
export async function safeFetch(raw: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const maxRedirects = opts.maxRedirects ?? 3;
  const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
  let url = checkUrl(raw);
  for (let hop = 0; ; hop++) {
    const address = await pinAddress(url, opts);
    const res = await requestOnce(url, address, opts.maxBytes, deadline);
    if (res.location !== null) {
      if (hop >= maxRedirects) throw new SafeFetchError("file URL redirected too many times", "too_many_redirects", false);
      let next: URL;
      try {
        next = new URL(res.location, url);
      } catch {
        throw new SafeFetchError("file URL redirected to an invalid location", "bad_url", false);
      }
      url = checkUrl(next);
      continue;
    }
    if (!res.bytes) {
      throw new SafeFetchError(`file download failed (http ${res.status})`, "http", res.status >= 500 || res.status === 429, res.status);
    }
    return { status: res.status, contentType: res.contentType, bytes: res.bytes, url: url.toString() };
  }
}

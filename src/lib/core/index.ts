import type { DecisionKind, Member } from "@/lib/types";
import { DEFAULT_RETRY, withRetry, type RetryPolicy } from "@/lib/core/retry";
import { SessionManager, type SessionOptions } from "@/lib/core/session";
import { child, text, type CoreOperation, type SoapFields, type SoapNode } from "@/lib/core/soap";
import { formatRupees, parseRupeesToPaise } from "@/lib/core/amount";
import { safeErrorText } from "@/lib/redact";

export { CoreFault, CoreTransportError, isRetryable } from "@/lib/core/soap";
export { RetryExhaustedError } from "@/lib/core/retry";

export type CoreConfig = Omit<SessionOptions, "fetch"> & {
  retry: RetryPolicy;
  policyCacheTtlMs: number;
  fetch?: typeof fetch;
};

function envConfig(): CoreConfig {
  return {
    url: process.env.CORE_SOAP_URL ?? "",
    username: process.env.CORE_USERNAME ?? "",
    password: process.env.CORE_PASSWORD ?? "",
    timeoutMs: 20_000,
    maxAgeMs: 4 * 60_000,
    maxCalls: 23,
    maxRelogins: 3,
    retry: DEFAULT_RETRY,
    policyCacheTtlMs: 10 * 60_000,
  };
}

type Client = { config: CoreConfig; session: SessionManager };
let client: Client | null = null;

// Replaces the process-wide client (tests point it at a local mock server).
export function configureCore(overrides: Partial<CoreConfig> = {}) {
  const base = envConfig();
  const config: CoreConfig = { ...base, ...overrides, retry: { ...base.retry, ...overrides.retry } };
  client = { config, session: new SessionManager(config) };
  policyCache.clear();
  return client;
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// The password travels in the SOAP body, so plain http is allowed only to a local mock or in dev.
export function assertSecureCoreUrl(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("CORE_SOAP_URL is not a valid URL");
  }
  if (parsed.protocol === "https:") return;
  if (parsed.protocol === "http:" && (LOOPBACK_HOSTS.has(parsed.hostname) || process.env.NODE_ENV === "development")) return;
  throw new Error(`CORE_SOAP_URL must use https (got ${parsed.protocol})`);
}

function getClient(): Client {
  if (!client) client = configureCore();
  if (!client.config.url) throw new Error("CORE_SOAP_URL is not set");
  assertSecureCoreUrl(client.config.url);
  return client;
}

export function coreSessionStats() {
  return { logins: client?.session.logins ?? 0 };
}

async function callCore(operation: Exclude<CoreOperation, "Login">, fields: SoapFields): Promise<SoapNode> {
  const { session, config } = getClient();
  return withRetry(({ deadline }) => session.call(operation, fields, deadline), config.retry, (err, attempt, delayMs) => {
    console.warn(`[core] ${operation} attempt ${attempt} failed (${safeErrorText(err)}); retrying in ${delayMs} ms`);
  });
}

const policyCache = new Map<string, { expiresAt: number; value: Promise<Member> }>();

export function clearPolicyCache() {
  policyCache.clear();
}

export async function getPolicy(policyNumber: string): Promise<Member> {
  const key = policyNumber.trim().toUpperCase();
  const hit = policyCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const value = callCore("GetPolicy", { PolicyNumber: policyNumber.trim() }).then(toMember);
  policyCache.set(key, { expiresAt: Date.now() + getClient().config.policyCacheTtlMs, value });
  // Never cache a failure; concurrent callers still share the one in-flight request.
  value.catch(() => {
    if (policyCache.get(key)?.value === value) policyCache.delete(key);
  });
  return value;
}

function toMember(res: SoapNode): Member {
  const p = child(res, "Policy") ?? res;
  const sumInsuredPaise = parseRupeesToPaise(text(p, "SumInsured"));
  return {
    policyNumber: text(p, "PolicyNumber"),
    plan: text(p, "Plan"),
    memberName: text(p, "MemberName"),
    age: Number(text(p, "Age")),
    gender: text(p, "Gender"),
    dateOfBirth: text(p, "DateOfBirth"),
    sumInsuredPaise: sumInsuredPaise ?? 0,
    firstPolicyStartDate: text(p, "FirstPolicyStartDate"),
  };
}

export type SubmitDecisionInput = {
  claimId: string;
  decision: DecisionKind;
  payablePaise: number;
  remarks: string;
  requestId: string;
};

export async function submitDecision(input: SubmitDecisionInput): Promise<{ referenceNumber: string; status: string }> {
  if (!input.requestId) throw new Error("submitDecision needs a requestId: without one every retry creates a new core submission");
  const res = await callCore("SubmitClaimDecision", {
    ClaimId: input.claimId,
    Decision: input.decision.toUpperCase(),
    PayableAmount: formatRupees(input.payablePaise),
    Remarks: input.remarks,
    RequestId: input.requestId,
  });
  return { referenceNumber: text(res, "ReferenceNumber"), status: text(res, "Status") };
}

export async function getClaimStatus(claimId: string): Promise<{ status: string; referenceNumber: string | null; payablePaise: number | null }> {
  const res = await callCore("GetClaimStatus", { ClaimId: claimId });
  return {
    status: text(res, "Status"),
    referenceNumber: text(res, "ReferenceNumber") || null,
    payablePaise: parseRupeesToPaise(text(res, "PayableAmount")),
  };
}

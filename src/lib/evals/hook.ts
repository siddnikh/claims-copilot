import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Claim } from "@/generated/prisma/client";
import type { AdjudicationResult, ClaimFacts } from "@/lib/types";

// Every protection below is opt-in: with its env var unset the hook behaves exactly as the grader contract expects.

export function evalHookEnabled(now = new Date()) {
  if (process.env.EVAL_HOOK_ENABLED !== "true") return false;
  const until = process.env.EVAL_HOOK_UNTIL;
  if (until) {
    const deadline = Date.parse(until);
    // An unparseable deadline switches the hook off rather than leaving it on forever.
    if (Number.isNaN(deadline) || now.getTime() >= deadline) return false;
  }
  const coreHosts = parseHostList(process.env.EVAL_HOOK_CORE_HOSTS);
  if (coreHosts && !hostAllowed(process.env.CORE_SOAP_URL ?? "", coreHosts)) return false;
  return true;
}

// Comma-separated host names. "example.com" matches only that host; ".example.com" matches its subdomains too.
export function parseHostList(value: string | undefined): string[] | null {
  const hosts = (value ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return hosts.length ? hosts : null;
}

export function hostAllowed(url: string, allowed: string[]) {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  return allowed.some((entry) => (entry.startsWith(".") ? host.endsWith(entry) || host === entry.slice(1) : host === entry));
}

export function disallowedFiles(files: string[]) {
  const allowed = parseHostList(process.env.EVAL_ALLOWED_FILE_HOSTS);
  if (!allowed) return [];
  return files.filter((f) => !hostAllowed(f, allowed));
}

export function submissionHash(s: { policy_number: string; network: boolean; files: string[] }) {
  return createHash("sha256").update([s.policy_number, String(s.network), ...s.files].join("\n")).digest("hex");
}

export const resetOnNewSubmission = () => process.env.EVAL_RESET_ON_NEW_SUBMISSION === "true";

// The capability is bound to the claim row id, which survives resubmissions, so a status URL stays valid.
function capability(token: string, claimRowId: string) {
  return createHmac("sha256", token).update(claimRowId).digest("base64url");
}

export function statusUrl(claim: { id: string; externalId: string }, requestUrl: string) {
  const base = process.env.EVAL_PUBLIC_BASE_URL || requestUrl;
  const url = new URL(`/api/eval/claims/${encodeURIComponent(claim.externalId)}`, base);
  const token = process.env.EVAL_HOOK_TOKEN;
  if (token) url.searchParams.set("t", capability(token, claim.id));
  return url.toString();
}

export function statusAccessAllowed(claimRowId: string, presented: string | null) {
  const token = process.env.EVAL_HOOK_TOKEN;
  if (!token) return true;
  if (!presented) return false;
  const expected = Buffer.from(capability(token, claimRowId));
  const given = Buffer.from(presented);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

type StatusClaim = Pick<Claim, "status" | "fields" | "decision" | "officerDecision" | "payablePaise" | "officerPayablePaise" | "fraudFlags">;

export const STATUS_SELECT = {
  id: true,
  source: true,
  status: true,
  fields: true,
  decision: true,
  officerDecision: true,
  payablePaise: true,
  officerPayablePaise: true,
  fraudFlags: true,
} as const;

// The exact response shape the automated tests read. Do not change field names.
export function evalStatus(claim: StatusClaim) {
  if (claim.status !== "ready") return { status: claim.status, result: null };
  const fields = (claim.fields ?? {}) as Record<string, unknown>;
  return {
    status: claim.status,
    result: {
      decision: claim.officerDecision ?? claim.decision,
      payable_amount: (claim.officerPayablePaise ?? claim.payablePaise ?? 0) / 100,
      fields: {
        patient_name: fields.patient_name ?? null,
        admission_date: fields.admission_date ?? null,
        discharge_date: fields.discharge_date ?? null,
        diagnosis: fields.diagnosis ?? null,
        total_billed: fields.total_billed ?? null,
      },
      fraud_flags: claim.fraudFlags,
    },
  };
}

// The claim-level fields stored on Claim.fields and returned by the hook.
export function hookFields(facts: Pick<ClaimFacts, "patientName" | "admissionDate" | "dischargeDate" | "diagnosis">, result: Pick<AdjudicationResult, "billedPaise">) {
  return {
    patient_name: facts.patientName.value,
    admission_date: facts.admissionDate.value,
    discharge_date: facts.dischargeDate.value,
    diagnosis: facts.diagnosis.value,
    total_billed: result.billedPaise / 100,
  };
}

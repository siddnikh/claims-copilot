import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { CoreFault, getPolicy } from "@/lib/core";
import { safeErrorText } from "@/lib/redact";
import type { Member } from "@/lib/types";
import type { Prisma } from "@/generated/prisma/client";

type ClaimRef = { id: string; policyNumber: string; member: unknown };

const norm = (s: string) => s.trim().toUpperCase();

// Claim.member is reused only if it belongs to the claim's current policy number (a resubmission can change it).
export function memberSnapshot(claim: ClaimRef): Member | null {
  const m = claim.member as Partial<Member> | null;
  if (!m || typeof m !== "object" || typeof m.policyNumber !== "string" || typeof m.plan !== "string") return null;
  return norm(m.policyNumber) === norm(claim.policyNumber) ? (m as Member) : null;
}

// Claim.member holds the full record; the audit row, which is never deleted, keeps only what explains the decision.
export function memberAuditSummary(member: Member): Prisma.InputJsonValue {
  return { policyNumber: member.policyNumber, plan: member.plan, sumInsuredPaise: member.sumInsuredPaise, age: member.age, found: true };
}

export const isPermanentCoreFault = (err: unknown): err is CoreFault => err instanceof CoreFault && !err.retryable;

// Process-local: saves a second 4-6 s core call when adjudication runs in the same instance as the prefetch.
const prefetchFaults = new Map<string, CoreFault>();

export type ResolvedMember = { member: Member; fault: null } | { member: null; fault: CoreFault };

// Permanent faults (POLICY_NOT_FOUND, INVALID_REQUEST) are returned, not thrown, so the claim goes to `query`
// instead of burning job retries and ending `failed`. Retryable errors still throw.
export async function resolveMember(claim: ClaimRef): Promise<ResolvedMember> {
  const snapshot = memberSnapshot(claim);
  if (snapshot) return { member: snapshot, fault: null };
  const known = prefetchFaults.get(claim.id);
  if (known) {
    prefetchFaults.delete(claim.id);
    return { member: null, fault: known };
  }
  try {
    const member = await getPolicy(claim.policyNumber);
    await audit(claim.id, "core", "core.policy_fetched", memberAuditSummary(member));
    return { member, fault: null };
  } catch (err) {
    if (!isPermanentCoreFault(err)) throw err;
    await audit(claim.id, "core", "core.policy_fault", { code: err.code, message: err.faultstring });
    return { member: null, fault: err };
  }
}

// Runs during ingest so the core round trip overlaps page reading. Never throws: adjudication fetches again if needed.
export async function prefetchPolicy(claim: ClaimRef): Promise<void> {
  if (memberSnapshot(claim)) return;
  try {
    const member = await getPolicy(claim.policyNumber);
    await db.claim.update({ where: { id: claim.id }, data: { member: member as Prisma.InputJsonValue } });
    await audit(claim.id, "core", "core.policy_fetched", memberAuditSummary(member));
  } catch (err) {
    if (isPermanentCoreFault(err)) prefetchFaults.set(claim.id, err);
    await audit(claim.id, "core", "core.policy_prefetch_failed", {
      code: err instanceof CoreFault ? err.code : null,
      message: safeErrorText(err),
    }).catch(() => {});
  }
}

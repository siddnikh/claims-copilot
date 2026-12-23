import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { CoreFault, getClaimStatus, submitDecision } from "@/lib/core";
import { RetryExhaustedError } from "@/lib/core/retry";
import { safeErrorText } from "@/lib/redact";
import type { DecisionKind } from "@/lib/types";

// Bump only when the meaning of a submission changes: a new version yields new RequestIds,
// so the core would record every claim again.
export const PUSH_VERSION = "v1";

// Status the core reports once it holds a decision for the claim; unknown claims read PENDING.
export const CORE_DECIDED_STATUS = "DECIDED";

export function deriveRequestId(claimId: string, decision: DecisionKind, payablePaise: number, version = PUSH_VERSION): string {
  const digest = createHash("sha256").update(`${version}|${claimId}|${decision}|${payablePaise}`).digest("hex");
  return `cc-${version}-${digest.slice(0, 32)}`;
}

export type PushResult =
  | { ok: true; requestId: string; referenceNumber: string; status: string; alreadySubmitted: boolean }
  | { ok: false; requestId: string; error: string; permanent: true };

export const MAX_REMARKS_CHARS = 1000;

// Remarks quote line descriptions from claimant documents, and the core's own UI may render them
// unescaped. Keep printable text only: letters, marks, numbers, punctuation, symbols and spaces.
export function sanitizeRemarks(remarks: string): string {
  return remarks
    .replace(/[^\p{L}\p{M}\p{N}\p{P}\p{S}\p{Zs}]+/gu, " ")
    .replace(/[<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_REMARKS_CHARS);
}

function isPermanent(err: unknown): boolean {
  const root = err instanceof RetryExhaustedError ? err.lastError : err;
  return root instanceof CoreFault && !root.retryable;
}

async function finalDecision(claimId: string) {
  const claim = await db.claim.findUniqueOrThrow({ where: { id: claimId } });
  const decision = claim.officerDecision ?? claim.decision;
  if (!decision) throw new Error(`claim ${claimId} has no decision to push`);
  let payablePaise = claim.officerPayablePaise ?? claim.payablePaise;
  if (payablePaise == null) {
    if (decision !== "reject" && decision !== "query") throw new Error(`claim ${claimId} has decision ${decision} but no payable amount`);
    payablePaise = 0;
  }

  let remarks: string;
  if (claim.officerDecision) {
    const action = await db.officerAction.findFirst({ where: { claimId }, orderBy: { createdAt: "desc" } });
    remarks = action?.reason ?? `Officer decision: ${decision}`;
  } else {
    const adj = await db.adjudication.findFirst({ where: { claimId }, orderBy: { createdAt: "desc" } });
    const reasons = ((adj?.citations as { reasons?: unknown } | null)?.reasons ?? []) as unknown[];
    remarks = reasons.filter((r) => typeof r === "string").join("; ") || `Decision: ${decision}`;
  }
  return { claim, decision, payablePaise, remarks: sanitizeRemarks(remarks) };
}

async function upsertSubmission(data: { claimId: string; requestId: string; decision: DecisionKind; payablePaise: number; remarks: string }) {
  try {
    return await db.coreSubmission.upsert({ where: { requestId: data.requestId }, create: data, update: {} });
  } catch (err) {
    // Two concurrent upserts can both miss and race on the unique index; the loser just reads the winner's row.
    if ((err as { code?: string })?.code === "P2002") return db.coreSubmission.findUniqueOrThrow({ where: { requestId: data.requestId } });
    throw err;
  }
}

export async function pushDecision(claimId: string): Promise<PushResult> {
  const { claim, decision, payablePaise, remarks } = await finalDecision(claimId);
  const requestId = deriveRequestId(claim.id, decision, payablePaise);

  // The row is written before the core call, so a crash after the call leaves a pending row whose
  // RequestId replays to the core's first result instead of creating a second submission.
  const row = await upsertSubmission({ claimId, requestId, decision, payablePaise, remarks });
  if (row.status === "submitted" && row.referenceNumber) {
    return { ok: true, requestId, referenceNumber: row.referenceNumber, status: row.coreStatus ?? "", alreadySubmitted: true };
  }

  await db.coreSubmission.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
  try {
    const res = await submitDecision({ claimId: claim.externalId, decision: row.decision, payablePaise: row.payablePaise, remarks: row.remarks, requestId });
    await db.coreSubmission.update({
      where: { id: row.id },
      data: { status: "submitted", referenceNumber: res.referenceNumber, coreStatus: res.status, submittedAt: new Date(), lastError: null },
    });
    await audit(claimId, "core", "core.submitted", {
      requestId,
      decision: row.decision,
      payablePaise: row.payablePaise,
      referenceNumber: res.referenceNumber,
      status: res.status,
    });
    return { ok: true, requestId, referenceNumber: res.referenceNumber, status: res.status, alreadySubmitted: false };
  } catch (err) {
    const permanent = isPermanent(err);
    const error = safeErrorText(err);
    await db.coreSubmission.update({ where: { id: row.id }, data: { lastError: error, status: permanent ? "failed" : "pending" } });
    await audit(claimId, "core", "core.submit_failed", { requestId, error, permanent });
    if (permanent) return { ok: false, requestId, error, permanent: true };
    throw err;
  }
}

export type ReconcileResult =
  | { skipped: true; reason: string }
  | { skipped: false; matched: boolean; coreStatus: string; corePayablePaise: number | null; mismatches: string[] };

export async function reconcile(claimId: string): Promise<ReconcileResult> {
  const claim = await db.claim.findUniqueOrThrow({ where: { id: claimId } });
  const sub = await db.coreSubmission.findFirst({
    where: { claimId, status: "submitted" },
    orderBy: [{ submittedAt: "desc" }, { createdAt: "desc" }],
  });
  if (!sub) return { skipped: true, reason: "no submitted decision" };

  const core = await getClaimStatus(claim.externalId);
  const mismatches: string[] = [];
  if (core.status !== CORE_DECIDED_STATUS) mismatches.push(`status ${core.status || "(empty)"}, expected ${CORE_DECIDED_STATUS}`);
  if (core.referenceNumber !== sub.referenceNumber) mismatches.push(`reference ${core.referenceNumber ?? "(none)"}, expected ${sub.referenceNumber}`);
  if (core.payablePaise !== sub.payablePaise) mismatches.push(`payable ${core.payablePaise ?? "(none)"} paise, expected ${sub.payablePaise}`);

  await db.coreSubmission.update({
    where: { id: sub.id },
    data: { coreStatus: core.status, corePayablePaise: core.payablePaise, reconciledAt: new Date() },
  });
  const payload = {
    requestId: sub.requestId,
    referenceNumber: sub.referenceNumber,
    expected: { decision: sub.decision, payablePaise: sub.payablePaise },
    core: { status: core.status, referenceNumber: core.referenceNumber, payablePaise: core.payablePaise },
    mismatches,
  };
  await audit(claimId, "core", mismatches.length ? "core.mismatch" : "core.reconciled", payload);
  return { skipped: false, matched: mismatches.length === 0, coreStatus: core.status, corePayablePaise: core.payablePaise, mismatches };
}

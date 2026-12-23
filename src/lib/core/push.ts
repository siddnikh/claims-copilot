import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { CoreFault, getClaimStatus, submitDecision } from "@/lib/core";
import { RetryExhaustedError } from "@/lib/core/retry";
import { safeErrorText } from "@/lib/redact";
import type { DecisionKind } from "@/lib/types";
import type { OfficerAction } from "@/generated/prisma/client";

// Bump only when the meaning of a submission changes: a new version yields new RequestIds,
// so the core would record every claim again. v2 binds the RequestId to the officer action, so a decision
// changed and later changed back is a new submission (an amendment), not a replay of the first one.
export const PUSH_VERSION = "v2";

// Status the core reports once it holds a decision for the claim; unknown claims read PENDING.
export const CORE_DECIDED_STATUS = "DECIDED";

// Officer actions that put a decision in force, and those that take it out of force.
export const DECISION_ACTIONS = ["approve", "override"] as const;
const CLEARING_ACTIONS = new Set(["undo", "reopen", "signoff_returned"]);

export function deriveRequestId(claimId: string, decision: DecisionKind, payablePaise: number, actionId: string, version = PUSH_VERSION): string {
  const digest = createHash("sha256").update(`${version}|${claimId}|${decision}|${payablePaise}|${actionId}`).digest("hex");
  return `cc-${version}-${digest.slice(0, 32)}`;
}

export type PushResult =
  | { ok: true; requestId: string; referenceNumber: string; status: string; alreadySubmitted: boolean }
  | { ok: false; requestId: string | null; error: string; permanent: true };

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

type ActionDetails = { adjudicationId?: string; requiresSignoff?: boolean; decisionActionId?: string; signerRole?: string };
const detailsOf = (a: Pick<OfficerAction, "details">) => (a.details ?? {}) as ActionDetails;

export type DecisionInForce = { action: OfficerAction; signoff: OfficerAction | null; needsSignoff: boolean; adjudicationId: string };

// Replays the officer actions in order: the decision in force is the last approve/override for the latest
// adjudication that no later undo, reopen or returned sign-off cleared. Shared by push and the claim view.
export function decisionInForce(actions: OfficerAction[], latestAdjudicationId: string | null): DecisionInForce | null {
  if (!latestAdjudicationId) return null;
  let current: DecisionInForce | null = null;
  const ordered = [...actions].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  for (const a of ordered) {
    const d = detailsOf(a);
    if ((DECISION_ACTIONS as readonly string[]).includes(a.action)) {
      current =
        d.adjudicationId === latestAdjudicationId && a.toDecision
          ? { action: a, signoff: null, needsSignoff: a.toDecision === "reject" || d.requiresSignoff === true, adjudicationId: latestAdjudicationId }
          : null;
    } else if (CLEARING_ACTIONS.has(a.action)) {
      current = null;
    } else if (a.action === "signoff" && current !== null && d.decisionActionId === current.action.id) {
      const signed: DecisionInForce = { action: current.action, signoff: a, needsSignoff: current.needsSignoff, adjudicationId: current.adjudicationId };
      current = signed;
    }
  }
  return current;
}

export class PushRefused extends Error {}

// IRDAI: no claim decision may be outsourced, and no claim may be repudiated without the Claims Review
// Committee (team_lead stands in for it in the pilot). So nothing reaches the core without an officer action
// on the current adjudication, and a rejection additionally needs a sign-off by a different team lead.
async function authorisedDecision(claimId: string) {
  const claim = await db.claim.findUniqueOrThrow({ where: { id: claimId } });
  const latest = await db.adjudication.findFirst({ where: { claimId }, orderBy: { createdAt: "desc" }, select: { id: true, citations: true } });
  if (!latest) throw new PushRefused("The claim has no adjudication to decide on.");
  const actions = await db.officerAction.findMany({ where: { claimId }, orderBy: { createdAt: "asc" } });
  const inForce = decisionInForce(actions, latest.id);
  if (!inForce) throw new PushRefused("No officer has approved or changed the decision for the current adjudication.");

  const { action, signoff } = inForce;
  if (inForce.needsSignoff) {
    const what = action.toDecision === "reject" ? "A rejection" : "This decision";
    if (!signoff) throw new PushRefused(`${what} needs a team lead's sign-off before it is sent to the core.`);
    if (signoff.officerId === action.officerId) throw new PushRefused(`${what} must be signed off by someone other than the officer who made it.`);
    const signer = await db.user.findUnique({ where: { id: signoff.officerId }, select: { role: true } });
    if (signer?.role !== "team_lead") throw new PushRefused(`${what} must be signed off by a team lead.`);
  }

  const decision = action.toDecision as DecisionKind;
  const payablePaise = decision === "reject" ? 0 : (action.toPaise ?? 0);
  if (decision === "query") throw new PushRefused("A query is not a decision; it is not sent to the core.");

  let remarks = action.reason?.trim() ?? "";
  if (!remarks) {
    const reasons = ((latest.citations as { reasons?: unknown } | null)?.reasons ?? []) as unknown[];
    remarks = reasons.filter((r) => typeof r === "string").join("; ") || `Decision: ${decision}`;
  }
  const earlier = await db.coreSubmission.findFirst({
    where: { claimId, status: "submitted", NOT: { requestId: deriveRequestId(claim.id, decision, payablePaise, action.id) } },
    orderBy: { submittedAt: "desc" },
  });
  if (earlier?.referenceNumber) remarks = `Amends core ref ${earlier.referenceNumber}. ${remarks}`;
  return { claim, decision, payablePaise, remarks: sanitizeRemarks(remarks), actionId: action.id };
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
  let authorised: Awaited<ReturnType<typeof authorisedDecision>>;
  try {
    authorised = await authorisedDecision(claimId);
  } catch (err) {
    if (!(err instanceof PushRefused)) throw err;
    await audit(claimId, "system", "core.push_refused", { error: err.message });
    return { ok: false, requestId: null, error: err.message, permanent: true };
  }
  const { claim, decision, payablePaise, remarks, actionId } = authorised;
  const requestId = deriveRequestId(claim.id, decision, payablePaise, actionId);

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
      officerActionId: actionId,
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

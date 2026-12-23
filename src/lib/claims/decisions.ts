import "server-only";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { enqueue } from "@/lib/queue";
import { can } from "@/lib/auth/roles";
import { actorFor, type SessionUser } from "@/lib/auth/dal";
import { decisionInForce } from "@/lib/core/push";
import { MIN_NOTE_LENGTH, OVERRIDE_REASON_CATEGORIES, UNDO_WINDOW_MS } from "@/lib/claims/config";
import { buildClaimQueryLetter } from "@/lib/claims/letters";
import type { Prisma } from "@/generated/prisma/client";
import "@/lib/core/handlers";

export class DecisionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const note = z.string().trim().min(MIN_NOTE_LENGTH, `Write at least ${MIN_NOTE_LENGTH} characters so the reason makes sense later.`).max(1000);
const categories = OVERRIDE_REASON_CATEGORIES.map((c) => c.id) as [string, ...string[]];

export const DecisionRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), adjudicationId: z.string() }),
  z.object({
    action: z.literal("override"),
    adjudicationId: z.string(),
    decision: z.enum(["approve", "partial", "reject"]),
    payablePaise: z.number().int().min(0),
    reasonCategory: z.enum(categories, { error: "Choose a reason category." }),
    note,
    disputedLines: z.array(z.number().int()).max(500).default([]),
  }),
  z.object({ action: z.literal("signoff"), decisionActionId: z.string() }),
  z.object({ action: z.literal("return"), decisionActionId: z.string(), note }),
  z.object({ action: z.literal("undo"), decisionActionId: z.string() }),
  z.object({ action: z.literal("reopen"), note }),
  z.object({
    action: z.literal("query"),
    recipient: z.enum(["hospital", "member"]),
    items: z.array(z.string().trim().min(3).max(300)).min(1, "Tick at least one document to ask for.").max(30),
    memberOwnDocuments: z.boolean().default(false),
  }),
  z.object({ action: z.literal("documents_received"), note: z.string().trim().max(1000).default("") }),
  z.object({ action: z.literal("refer"), target: z.enum(["medical", "siu", "lead"]), note }),
  z.object({ action: z.literal("signal_review"), signalId: z.string(), verdict: z.enum(["refer_siu", "dismissed"]), note }),
]);

export type DecisionRequest = z.infer<typeof DecisionRequestSchema>;
export type DecisionResponse = { ok: true; message: string; undoUntil?: string; decisionActionId?: string };

const json = (v: unknown) => v as Prisma.InputJsonValue;

async function load(claimId: string) {
  const claim = await db.claim.findUnique({ where: { id: claimId } });
  if (!claim) throw new DecisionError("Claim not found.", 404);
  const latest = await db.adjudication.findFirst({ where: { claimId }, orderBy: { createdAt: "desc" } });
  const actions = await db.officerAction.findMany({ where: { claimId }, orderBy: { createdAt: "asc" } });
  return { claim, latest, actions, inForce: decisionInForce(actions, latest?.id ?? null) };
}

function requireCan(user: SessionUser, capability: Parameters<typeof can>[1]) {
  if (!can(user.role, capability)) throw new DecisionError("Your role does not allow this.", 403);
}

async function cancelQueuedPush(claimId: string) {
  const res = await db.job.updateMany({
    where: { claimId, kind: "core.push", status: "queued" },
    data: { status: "failed", lastError: "Cancelled: the officer decision was undone or reopened", finishedAt: new Date() },
  });
  return res.count;
}

async function schedulePush(claimId: string, decisionActionId: string) {
  await enqueue("core.push", { claimId, payload: { decisionActionId }, delayMs: UNDO_WINDOW_MS });
  return new Date(Date.now() + UNDO_WINDOW_MS).toISOString();
}

export async function applyDecision(claimId: string, user: SessionUser, req: DecisionRequest): Promise<DecisionResponse> {
  const ctx = await load(claimId);
  const { claim, latest, inForce } = ctx;
  const actor = actorFor(user);

  switch (req.action) {
    case "approve":
    case "override": {
      requireCan(user, "claims.decide");
      if (claim.status !== "ready" || !latest) throw new DecisionError("The claim is not ready to decide yet.", 409);
      if (latest.id !== req.adjudicationId) throw new DecisionError("The claim was re-adjudicated while you were looking at it. Reload to see the new proposal.", 409);
      if (inForce) throw new DecisionError("This claim already has a decision. A team lead can reopen it to change it.", 409);

      let toDecision: "approve" | "partial" | "reject";
      let toPaise: number;
      if (req.action === "approve") {
        if (latest.decision === "query") throw new DecisionError("The copilot did not propose a decision. Use Change to decide, or raise a query.", 409);
        toDecision = latest.decision;
        toPaise = latest.decision === "reject" ? 0 : latest.payablePaise;
      } else {
        toDecision = req.decision;
        toPaise = req.decision === "reject" ? 0 : req.payablePaise;
        const sumInsured = (claim.member as { sumInsuredPaise?: number } | null)?.sumInsuredPaise ?? null;
        if (toPaise > latest.billedPaise) throw new DecisionError("The payable cannot be more than the billed amount.", 400);
        if (sumInsured != null && toPaise > sumInsured) throw new DecisionError("The payable cannot be more than the sum insured.", 400);
        if (toDecision !== "reject" && toPaise === 0) throw new DecisionError("A payable of ₹0 is a rejection. Choose Reject instead.", 400);
        if (toDecision === "partial" && toPaise === latest.billedPaise) throw new DecisionError("Paying the full bill is an approval. Choose Approve instead.", 400);
      }

      const overLimit = user.role === "officer" && user.approvalLimitPaise != null && toPaise > user.approvalLimitPaise;
      const requiresSignoff = toDecision === "reject" || overLimit;
      const signoffReason = toDecision === "reject" ? "rejection" : overLimit ? "approval_limit" : null;

      const moved = await db.claim.updateMany({
        where: { id: claimId, workflowState: { not: "pending_signoff" } },
        data: {
          officerDecision: toDecision,
          officerPayablePaise: toPaise,
          officerId: user.id,
          decidedAt: requiresSignoff ? null : new Date(),
          workflowState: requiresSignoff ? "pending_signoff" : "none",
        },
      });
      if (moved.count === 0) throw new DecisionError("Another decision on this claim is waiting for sign-off.", 409);

      const action = await db.officerAction.create({
        data: {
          claimId,
          officerId: user.id,
          action: req.action,
          fromDecision: latest.decision,
          toDecision,
          fromPaise: latest.payablePaise,
          toPaise,
          reason: req.action === "override" ? req.note : null,
          reasonCategory: req.action === "override" ? req.reasonCategory : null,
          details: json({ adjudicationId: latest.id, requiresSignoff, signoffReason, disputedLines: req.action === "override" ? req.disputedLines : [] }),
        },
      });
      await audit(claimId, actor, `officer.${req.action}`, json({
        decisionActionId: action.id,
        from: { decision: latest.decision, payablePaise: latest.payablePaise },
        to: { decision: toDecision, payablePaise: toPaise },
        reasonCategory: req.action === "override" ? req.reasonCategory : null,
        note: req.action === "override" ? req.note : null,
        disputedLines: req.action === "override" ? req.disputedLines : [],
        adjudicationId: latest.id,
      }));
      if (requiresSignoff) {
        await audit(claimId, actor, "signoff.requested", json({ decisionActionId: action.id, reason: signoffReason }));
        const message = toDecision === "reject" ? "Sent for rejection sign-off. A team lead must approve it before it goes to the core." : "Above your approval limit: sent for team lead approval.";
        return { ok: true, message, decisionActionId: action.id };
      }
      const undoUntil = await schedulePush(claimId, action.id);
      return { ok: true, message: "Decision saved. Sending to core in 10 s.", undoUntil, decisionActionId: action.id };
    }

    case "signoff":
    case "return": {
      requireCan(user, "claims.signoff");
      if (!inForce || inForce.action.id !== req.decisionActionId || !inForce.needsSignoff || inForce.signoff) {
        throw new DecisionError("This decision is not waiting for sign-off any more. Reload the claim.", 409);
      }
      if (inForce.action.officerId === user.id) throw new DecisionError("You made this decision, so another team lead must sign it off.", 403);
      if (req.action === "signoff") {
        const action = await db.officerAction.create({
          data: { claimId, officerId: user.id, action: "signoff", toDecision: inForce.action.toDecision, toPaise: inForce.action.toPaise, details: json({ decisionActionId: inForce.action.id, signerRole: user.role }) },
        });
        await db.claim.update({ where: { id: claimId }, data: { workflowState: "none", decidedAt: new Date() } });
        await audit(claimId, actor, inForce.action.toDecision === "reject" ? "crc.approved" : "signoff.approved", json({ decisionActionId: inForce.action.id, signoffActionId: action.id, decision: inForce.action.toDecision, payablePaise: inForce.action.toPaise }));
        const undoUntil = await schedulePush(claimId, inForce.action.id);
        return { ok: true, message: "Signed off. Sending to core in 10 s.", undoUntil, decisionActionId: inForce.action.id };
      }
      await db.officerAction.create({ data: { claimId, officerId: user.id, action: "signoff_returned", reason: req.note, details: json({ decisionActionId: inForce.action.id }) } });
      await db.claim.update({ where: { id: claimId }, data: { workflowState: "none", officerDecision: null, officerPayablePaise: null, decidedAt: null } });
      await audit(claimId, actor, inForce.action.toDecision === "reject" ? "crc.returned" : "signoff.returned", json({ decisionActionId: inForce.action.id, note: req.note }));
      return { ok: true, message: "Returned to the officer with your note." };
    }

    case "undo": {
      if (!inForce || inForce.action.id !== req.decisionActionId) throw new DecisionError("There is no decision to undo. Reload the claim.", 409);
      const isMaker = inForce.action.officerId === user.id;
      const isSigner = inForce.signoff?.officerId === user.id;
      if (!isMaker && !isSigner) throw new DecisionError("Only the officer who made the decision can undo it.", 403);
      const waitingForSignoff = inForce.needsSignoff && !inForce.signoff;
      if (!waitingForSignoff) {
        const cancelled = await cancelQueuedPush(claimId);
        if (cancelled === 0) throw new DecisionError("Too late to undo: the decision is already being sent to the core. A team lead can reopen it to change it.", 409);
      }
      await db.officerAction.create({ data: { claimId, officerId: user.id, action: "undo", details: json({ decisionActionId: inForce.action.id }) } });
      await db.claim.update({ where: { id: claimId }, data: { officerDecision: null, officerPayablePaise: null, decidedAt: null, workflowState: "none" } });
      await audit(claimId, actor, "officer.undo", json({ decisionActionId: inForce.action.id, withdrawnBeforeSignoff: waitingForSignoff }));
      return { ok: true, message: waitingForSignoff ? "Withdrawn. Nothing was sent for sign-off." : "Undone. Nothing was sent to the core." };
    }

    case "reopen": {
      requireCan(user, "claims.reopen");
      const submitted = await db.coreSubmission.count({ where: { claimId } });
      if (!inForce && submitted === 0) throw new DecisionError("The claim has no decision to reopen.", 409);
      await cancelQueuedPush(claimId);
      await db.officerAction.create({
        data: { claimId, officerId: user.id, action: "reopen", reason: req.note, fromDecision: inForce?.action.toDecision ?? null, fromPaise: inForce?.action.toPaise ?? null, details: json({ decisionActionId: inForce?.action.id ?? null }) },
      });
      await db.claim.update({ where: { id: claimId }, data: { officerDecision: null, officerPayablePaise: null, decidedAt: null, workflowState: "none" } });
      await audit(claimId, actor, "officer.reopen", json({ decisionActionId: inForce?.action.id ?? null, note: req.note, coreSubmissions: submitted }));
      return {
        ok: true,
        message: submitted ? "Reopened. A new decision will be sent to the core as an amendment of the earlier one." : "Reopened. The claim can be decided again.",
      };
    }

    case "query": {
      requireCan(user, "claims.decide");
      if (inForce) throw new DecisionError("This claim already has a decision. Reopen it before raising a query.", 409);
      // Built here only to validate; the same letter is rebuilt for preview and download from the stored items.
      const letter = await buildClaimQueryLetter(claimId, user.name, { recipient: req.recipient, items: req.items, memberOwnDocuments: req.memberOwnDocuments });
      if (!letter.ok) throw new DecisionError(letter.error, 400);
      const action = await db.officerAction.create({
        data: { claimId, officerId: user.id, action: "query_raised", details: json({ recipient: req.recipient, items: req.items, memberOwnDocuments: req.memberOwnDocuments, subject: letter.letter.subject }) },
      });
      await db.claim.update({ where: { id: claimId }, data: { workflowState: "awaiting_documents" } });
      await audit(claimId, actor, "officer.query_raised", json({ actionId: action.id, recipient: req.recipient, items: req.items }));
      return { ok: true, message: "Query raised. The claim is now awaiting documents; send the letter through the usual channel." };
    }

    case "documents_received": {
      requireCan(user, "claims.decide");
      if (claim.workflowState !== "awaiting_documents") throw new DecisionError("The claim is not awaiting documents.", 409);
      await db.officerAction.create({ data: { claimId, officerId: user.id, action: "query_closed", reason: req.note || null } });
      await db.claim.update({ where: { id: claimId }, data: { workflowState: "none" } });
      await audit(claimId, actor, "officer.query_closed", json({ note: req.note || null }));
      return { ok: true, message: "Marked as received. The claim is back in review." };
    }

    case "refer": {
      requireCan(user, "claims.decide");
      const kind = `refer_${req.target}`;
      await db.officerAction.create({ data: { claimId, officerId: user.id, action: kind, reason: req.note, details: json({ target: req.target }) } });
      if (claim.workflowState === "none") await db.claim.update({ where: { id: claimId }, data: { workflowState: "referred" } });
      await audit(claimId, actor, `officer.${kind}`, json({ note: req.note }));
      const label = req.target === "siu" ? "the investigation unit (SIU)" : req.target === "medical" ? "a medical officer" : "a team lead";
      return { ok: true, message: `Referred to ${label}. The claim stays with you.` };
    }

    case "signal_review": {
      requireCan(user, "claims.decide");
      const signal = await db.fraudSignal.findFirst({ where: { id: req.signalId, claimId } });
      if (!signal) throw new DecisionError("That signal is no longer on this claim. Reload the claim.", 404);
      const kind = req.verdict === "refer_siu" ? "refer_siu" : "fraud_dismissed";
      await db.officerAction.create({ data: { claimId, officerId: user.id, action: kind, reason: req.note, details: json({ signalId: signal.id, signalType: signal.type, target: "siu" }) } });
      if (kind === "refer_siu" && claim.workflowState === "none") await db.claim.update({ where: { id: claimId }, data: { workflowState: "referred" } });
      await audit(claimId, actor, kind === "refer_siu" ? "officer.refer_siu" : "officer.signal_dismissed", json({ signalId: signal.id, signalType: signal.type, note: req.note }));
      return { ok: true, message: kind === "refer_siu" ? "Referred to the investigation unit (SIU)." : "Recorded as not a concern, with your note." };
    }
  }
}

// S4: first open per user per claim per 10 minutes, for handling-time metrics.
export async function recordOpened(claimId: string, user: SessionUser) {
  const actor = actorFor(user);
  const recent = await db.auditEvent.findFirst({ where: { claimId, actor, type: "claim.opened", createdAt: { gt: new Date(Date.now() - 10 * 60_000) } }, select: { id: true } });
  if (recent) return false;
  const exists = await db.claim.count({ where: { id: claimId } });
  if (!exists) throw new DecisionError("Claim not found.", 404);
  await audit(claimId, actor, "claim.opened", {});
  return true;
}

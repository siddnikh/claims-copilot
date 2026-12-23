import "server-only";
import { db } from "@/lib/db";
import { decisionInForce } from "@/lib/core/push";
import { buildQueryLetter, buildSettlementLetter, needsSettlementLetter, type Letter } from "@/lib/letters";
import { PILOT_LETTER_LINKS, pilotLetterContext } from "@/lib/claims/config";
import type { AdjudicationResult, Citation, Member } from "@/lib/types";

export type LetterResult = { ok: true; letter: Letter } | { ok: false; error: string };

const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

async function claimBasics(claimId: string) {
  const claim = await db.claim.findUnique({
    where: { id: claimId },
    include: { fieldsList: { select: { name: true, value: true } }, fraudSignals: { select: { message: true } } },
  });
  if (!claim) return null;
  const field = (name: string) => claim.fieldsList.find((f) => f.name === name)?.value ?? null;
  return {
    claim,
    member: claim.member as Member | null,
    details: { claimId: claim.externalId, patientName: field("patientName"), hospital: field("hospital"), admissionDate: field("admissionDate"), dischargeDate: field("dischargeDate") },
  };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// The deduction or rejection letter for the decision in force (legal review F3). It is built from the engine's
// line reasons, so it is only offered when the officer's amount equals the adjudicated one.
export async function buildClaimSettlementLetter(claimId: string, officerName: string): Promise<LetterResult> {
  const basics = await claimBasics(claimId);
  if (!basics) return { ok: false, error: "Claim not found." };
  const { claim, member, details } = basics;
  if (!member) return { ok: false, error: "The member record from the core is missing, so no letter can be addressed." };
  const adj = await db.adjudication.findFirst({ where: { claimId }, orderBy: { createdAt: "desc" } });
  if (!adj) return { ok: false, error: "The claim has no adjudication yet." };
  const actions = await db.officerAction.findMany({ where: { claimId }, orderBy: { createdAt: "asc" } });
  const inForce = decisionInForce(actions, adj.id);
  if (!inForce) return { ok: false, error: "The letter is available once an officer has decided the claim." };

  const decision = inForce.action.toDecision!;
  const payablePaise = decision === "reject" ? 0 : (inForce.action.toPaise ?? 0);
  if (payablePaise !== adj.payablePaise) {
    return {
      ok: false,
      error:
        decision === "reject"
          ? "The copilot did not propose this rejection, so it has no member-facing reason to quote. Write the rejection letter by hand: state the policy clause you relied on and the Claims Review Committee approval date. Consistency signals must not be given as the reason."
          : "Your decision changes the copilot's amount, and the letter's line-by-line reasons come from the copilot's calculation. Write the deduction statement by hand for this claim.",
    };
  }
  const cites = (adj.citations ?? {}) as { citations?: Citation[]; reasons?: string[] };
  const result: AdjudicationResult = {
    decision,
    payablePaise,
    billedPaise: adj.billedPaise,
    lines: adj.lines as AdjudicationResult["lines"],
    steps: adj.steps as AdjudicationResult["steps"],
    citations: cites.citations ?? [],
    reasons: cites.reasons ?? [],
    notices: [],
    engineVersion: adj.engineVersion,
    rulesetVersion: adj.rulesetVersion,
  };
  if (!needsSettlementLetter(result)) return { ok: false, error: "The claim is paid in full, so no deduction letter is needed." };
  if (decision === "reject" && !inForce.signoff) return { ok: false, error: "The rejection letter is available after the team lead's sign-off (Claims Review Committee approval)." };
  try {
    const letter = buildSettlementLetter({
      result,
      member,
      claim: details,
      context: pilotLetterContext(officerName, today()),
      policyWordingUrl: PILOT_LETTER_LINKS.policyWordingUrl,
      crcApprovedOn: inForce.signoff ? inForce.signoff.createdAt.toISOString().slice(0, 10) : undefined,
      signalMessages: claim.fraudSignals.map((s) => s.message),
    });
    return { ok: true, letter };
  } catch (err) {
    return { ok: false, error: `No letter could be built: ${message(err)}` };
  }
}

export type QueryLetterRequest = { recipient: "hospital" | "member"; items: string[]; memberOwnDocuments: boolean };

export async function buildClaimQueryLetter(claimId: string, officerName: string, req: QueryLetterRequest): Promise<LetterResult> {
  const basics = await claimBasics(claimId);
  if (!basics) return { ok: false, error: "Claim not found." };
  const { claim, member, details } = basics;
  const earlier = await db.officerAction.findFirst({ where: { claimId, action: "query_raised" }, orderBy: { createdAt: "desc" } });
  const earlierDetails = (earlier?.details ?? null) as { recipient?: string } | null;
  const hospitalName = details.hospital ?? "the hospital";
  const memberName = member?.memberName ?? details.patientName ?? "the member";
  try {
    const letter = buildQueryLetter({
      claimId: claim.externalId,
      policyNumber: claim.policyNumber,
      patientName: details.patientName ?? memberName,
      submittedOn: claim.receivedAt.toISOString().slice(0, 10),
      recipient: req.recipient === "hospital" ? { kind: "hospital", name: hospitalName } : { kind: "member", name: memberName },
      missingDocuments: req.items,
      alreadyRequestedFrom: req.recipient === "member" && earlier && earlierDetails?.recipient === "hospital" ? { name: hospitalName, date: earlier.createdAt.toISOString().slice(0, 10) } : undefined,
      memberOwnDocuments: req.memberOwnDocuments,
      uploadUrl: PILOT_LETTER_LINKS.uploadUrl,
      replyEmail: PILOT_LETTER_LINKS.replyEmail,
      contact: PILOT_LETTER_LINKS.contact,
      context: pilotLetterContext(officerName, today()),
    });
    return { ok: true, letter };
  } catch (err) {
    return { ok: false, error: message(err) };
  }
}

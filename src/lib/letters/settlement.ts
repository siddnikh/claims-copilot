import type { AdjudicationResult, Citation, LineDecision, Member } from "@/lib/types";
import { rulesetForPlan, type Ruleset } from "@/lib/adjudication/policies";
import {
  aiAssistanceLine,
  assertMemberSafe,
  escapeCell,
  filterMemberReasons,
  grievanceBlock,
  inr,
  isConsistencySignalText,
  letterDate,
  letterhead,
  type ClaimDetails,
  type Letter,
  type LetterContext,
} from "./common";

export type SettlementLetterInput = {
  result: AdjudicationResult;
  member: Member;
  claim: ClaimDetails;
  context: LetterContext;
  policyWordingUrl: string;
  payment?: { accountLast4: string; creditBy: string };
  // Required for a rejection: no health claim may be repudiated without Claims Review Committee approval.
  crcApprovedOn?: string;
  // Messages of the claim's consistency signals, stripped from anything member-facing.
  signalMessages?: string[];
};

export type SettlementLetter = Letter & { kind: "settlement" | "rejection"; quotedClauses: Citation[] };

// A held claim gets a neutral query letter instead; a claim paid in full needs no letter.
export function needsSettlementLetter(result: Pick<AdjudicationResult, "decision" | "payablePaise" | "billedPaise">): boolean {
  return result.decision !== "query" && result.payablePaise < result.billedPaise;
}

const INTERNAL_WORDING = /officer|extraction|keyword|clause reasoning|\bmodel\b/i;

function memberText(engineText: string): string {
  return engineText
    .replace(/\s*\(clause [\d.]+\)/gi, "")
    .replace(/,?\s*matched by keyword rule/i, "")
    .replace(/:?\s*classified by extraction, not matched to a listed item; officer to confirm/i, "")
    .replace(/\d{4}-\d{2}-\d{2}/g, (iso) => letterDate(iso))
    .trim();
}

function lineReason(line: LineDecision): string {
  const text = memberText(line.reason);
  if (!text || INTERNAL_WORDING.test(text)) return line.payablePaise === 0 ? "Not payable under the clause shown" : "Reduced under the clause shown";
  return text;
}

const byClauseId = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

function quoteClauses(ids: Iterable<string>, ruleset: Ruleset, citations: Citation[]): Citation[] {
  return [...new Set(ids)].sort(byClauseId).map((id) => {
    // The citation is the ruleset text captured when the claim was decided; it wins over a later edit.
    const text = citations.find((c) => c.clause === id && c.plan === ruleset.plan)?.text ?? ruleset.clauses[id]?.text;
    if (!text) throw new Error(`Clause ${id} not found in ruleset ${ruleset.plan}`);
    return { clause: id, plan: ruleset.plan, text };
  });
}

function clauseQuote(c: Citation, ruleset: Ruleset): string {
  const title = ruleset.clauses[c.clause]?.title;
  return `**Clause ${c.clause}${title ? ` (${title})` : ""}:** "${c.text}"`;
}

export function buildSettlementLetter(input: SettlementLetterInput): SettlementLetter {
  const { result, member, claim, context: ctx } = input;
  if (result.decision === "query") throw new Error("Claim is on query: send a query letter, not a settlement letter");
  if (!needsSettlementLetter(result)) throw new Error("Claim is paid in full: no deduction letter is needed");
  const ruleset = rulesetForPlan(member.plan);
  if (!ruleset) throw new Error(`No ruleset for plan "${member.plan}"`);
  const fraudClause = ruleset.decision.fraudClause;
  const signals = input.signalMessages ?? [];
  const isSignal = (text: string) => isConsistencySignalText(text, fraudClause, signals);

  const rejection = result.payablePaise === 0;
  if (rejection && !input.crcApprovedOn) throw new Error("A rejection letter needs the Claims Review Committee approval date");

  // Billed-zero lines are repeat bill pages counted once; they are not deductions.
  const deducted = result.lines.filter((l) => l.billedPaise > 0 && l.payablePaise < l.billedPaise);
  const unexplainable = deducted.find((l) => isSignal(l.reason));
  if (unexplainable) throw new Error(`Line ${unexplainable.position} is deducted for a consistency signal; hold the claim and send a query letter`);

  // Steps for 5.1, 4.1 and 4.2 summarise line deductions already in the table; only steps whose clauses
  // touch no line (sub-limits, co-pay) are separate claim-level rows.
  const lineClauses = new Set(result.lines.flatMap((l) => l.clauses));
  const claimSteps = result.steps.filter((s) => s.deltaPaise !== 0 && s.clauses.every((c) => !lineClauses.has(c)));
  if (claimSteps.some((s) => isSignal(s.label))) throw new Error("A claim-level deduction cites a consistency signal; hold the claim and send a query letter");

  const linePayable = result.lines.reduce((s, l) => s + l.payablePaise, 0);
  if (linePayable + claimSteps.reduce((s, st) => s + st.deltaPaise, 0) !== result.payablePaise) {
    throw new Error("Line payables and claim-level steps do not add up to the payable amount");
  }

  const appliedIds = [...deducted.flatMap((l) => l.clauses), ...claimSteps.flatMap((s) => s.clauses)].filter((id) => id !== fraudClause);
  const quoted = quoteClauses(appliedIds, ruleset, result.citations);

  const subject = rejection ? "Your claim cannot be paid" : "Settlement of your claim with deductions";
  const name = member.memberName;
  const out: string[] = [
    letterhead(ctx.insurer, true),
    letterDate(ctx.date),
    `To: ${name} · Policy ${member.policyNumber} (${ruleset.planName}, UIN ${ruleset.uin}) · Claim ${claim.claimId}  \n` +
      `Patient: ${claim.patientName ?? name} · Hospital: ${claim.hospital ?? "not stated"} · Admitted ${letterDate(claim.admissionDate)}, discharged ${letterDate(claim.dischargeDate)}`,
    `**Subject: ${subject}**`,
    `Dear ${name},`,
  ];

  let opening = `We have assessed your claim for ${inr(result.billedPaise)}. **We will pay ${inr(result.payablePaise)}.**`;
  if (rejection) opening += " We are unable to pay this claim.";
  else if (input.payment) opening += ` The amount will be credited to your account ending ${input.payment.accountLast4} by ${letterDate(input.payment.creditBy)}.`;
  out.push(opening);

  if (rejection) {
    const reasons = filterMemberReasons(result.reasons, fraudClause, signals).map(memberText).filter(Boolean);
    if (!reasons.length) throw new Error("Rejection has no member-facing reason; it cannot be explained in a letter");
    out.push(`**Reason:** ${reasons.map((r) => (/[.!?]$/.test(r) ? r : `${r}.`)).join(" ")}`);
    out.push(...quoted.map((c) => clauseQuote(c, ruleset)));
    out.push(`This decision was approved by our Claims Review Committee on ${letterDate(input.crcApprovedOn)}.`);
  } else {
    const rows = ["| Bill item | Billed | Paid | Reason | Policy clause |", "|---|---|---|---|---|"];
    for (const l of deducted) {
      rows.push(`| ${escapeCell(l.description)} | ${inr(l.billedPaise)} | ${inr(l.payablePaise)} | ${escapeCell(lineReason(l))} | ${l.clauses.filter((c) => c !== fraudClause).join(", ")} |`);
    }
    const others = result.lines.filter((l) => l.billedPaise > 0 && !deducted.includes(l));
    if (others.length) {
      const sum = others.reduce((s, l) => s + l.billedPaise, 0);
      rows.push(`| All other items (${others.length}) | ${inr(sum)} | ${inr(sum)} | Paid in full | |`);
    }
    for (const s of claimSteps) {
      rows.push(`| | | | **${escapeCell(memberText(s.label))}: −${inr(-s.deltaPaise)}** | ${s.clauses.join(", ")} |`);
    }
    rows.push(`| **Total** | **${inr(result.billedPaise)}** | **${inr(result.payablePaise)}** | | |`);
    out.push("**Why the amount differs from the bill**", rows.join("\n"));
    out.push("**Policy clauses applied**", quoted.map((c) => `- ${clauseQuote(c, ruleset)}`).join("\n"));
  }

  out.push(
    `The full policy wording is at ${input.policyWordingUrl}. Clause texts quoted above are taken from it word for word.`,
    grievanceBlock(ctx),
    aiAssistanceLine(ctx),
    `Yours sincerely,  \n${ctx.officerName}, Claims Department, ${ctx.insurer.name}`,
  );

  const markdown = out.join("\n\n") + "\n";
  assertMemberSafe(markdown);
  return { kind: rejection ? "rejection" : "settlement", subject, markdown, quotedClauses: quoted };
}

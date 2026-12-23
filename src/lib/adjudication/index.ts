import type { AdjudicationResult, ClaimFacts, FraudSignalResult } from "@/lib/types";
import { matchesAny } from "@/lib/claim-utils";
import { interpretClause, type ClauseInterpretation } from "./clause-reasoning";
import { adjudicateFacts, ENGINE_VERSION, unadjudicable } from "./engine";
import { GOLD_PROFILE, RULESET_VERSION, rulesetForPlan, type RuleProfile } from "./policies";

export { ENGINE_VERSION, RULESET_VERSION };

export async function adjudicate(facts: ClaimFacts, fraud: FraudSignalResult[], profile: RuleProfile = GOLD_PROFILE): Promise<AdjudicationResult> {
  if (!facts.member) return unadjudicable(facts, "Member record not available from the core system");
  const ruleset = rulesetForPlan(facts.member.plan, profile);
  if (!ruleset) return unadjudicable(facts, `No ruleset for plan "${facts.member.plan}"`);

  // Only lines the deterministic rules cannot place go to clause reasoning; today it always answers null.
  const nonPayableMatched = (description: string) =>
    ruleset.nonPayables.items.some((i) => matchesAny(description, i.patterns) !== null);
  const ambiguous = facts.lines.filter((l) => (l.category === "other" || l.category === "non_payable") && !nonPayableMatched(l.description));
  const lineInterpretations = new Map<number, ClauseInterpretation>();
  const candidates = Object.values(ruleset.clauses);
  for (const line of ambiguous) {
    const answer = await interpretClause({ kind: "line", position: line.position, description: line.description, category: line.category, plan: ruleset.plan, candidates });
    if (answer) lineInterpretations.set(line.position, answer);
  }

  return adjudicateFacts(facts, fraud, ruleset, { lineInterpretations });
}

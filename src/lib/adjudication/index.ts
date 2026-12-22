import type { AdjudicationResult, ClaimFacts, FraudSignalResult } from "@/lib/types";

export async function adjudicate(facts: ClaimFacts, fraud: FraudSignalResult[]): Promise<AdjudicationResult> {
  void facts;
  void fraud;
  throw new Error("adjudicate not implemented");
}

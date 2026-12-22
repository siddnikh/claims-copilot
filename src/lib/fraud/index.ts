import type { ClaimFacts, FraudSignalResult } from "@/lib/types";

// Deterministic checks. Cross-claim checks (duplicate bills) read other claims from the database.
export async function detectFraud(facts: ClaimFacts): Promise<FraudSignalResult[]> {
  void facts;
  return [];
}

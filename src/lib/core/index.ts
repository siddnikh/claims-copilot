import type { DecisionKind, Member } from "@/lib/types";

export async function getPolicy(policyNumber: string): Promise<Member> {
  void policyNumber;
  throw new Error("core.getPolicy not implemented");
}

export type SubmitDecisionInput = {
  claimId: string;
  decision: DecisionKind;
  payablePaise: number;
  remarks: string;
  requestId: string;
};

export async function submitDecision(input: SubmitDecisionInput): Promise<{ referenceNumber: string; status: string }> {
  void input;
  throw new Error("core.submitDecision not implemented");
}

export async function getClaimStatus(claimId: string): Promise<{ status: string; referenceNumber: string | null; payablePaise: number | null }> {
  void claimId;
  throw new Error("core.getClaimStatus not implemented");
}

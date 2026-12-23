import { apiRequest } from "@/api/client";
import type { DecisionRequest, DecisionResponse } from "@/lib/claims/decisions";

export type { DecisionRequest, DecisionResponse };

// Every officer action on a claim goes through this one endpoint (approve, override, sign-off, undo, reopen, query, refer).
export function submitDecision(claimId: string, body: DecisionRequest) {
  return apiRequest<DecisionResponse>(`/api/claims/${encodeURIComponent(claimId)}/decision`, { body });
}

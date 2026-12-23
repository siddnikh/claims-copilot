import { apiRequest } from "@/api/client";
import type { Letter } from "@/lib/letters";

export type LetterRequest = { kind: "settlement" } | { kind: "query"; recipient: "hospital" | "member"; items: string[]; memberOwnDocuments: boolean };

export function markOpened(claimId: string) {
  return apiRequest<{ recorded: boolean }>(`/api/claims/${encodeURIComponent(claimId)}/opened`, { method: "POST", body: {} });
}

export function previewLetter(claimId: string, body: LetterRequest, signal?: AbortSignal) {
  return apiRequest<{ letter: Letter }>(`/api/claims/${encodeURIComponent(claimId)}/letter`, { body, signal });
}

export const pageImageUrl = (claimId: string, pageId: string) => `/api/claims/${encodeURIComponent(claimId)}/pages/${encodeURIComponent(pageId)}`;

export const originalFileUrl = (claimId: string, pageId: string) => `${pageImageUrl(claimId, pageId)}?original=1`;

import type { ClaimFacts, PageExtraction } from "@/lib/types";
import type { Claim, Page } from "@/generated/prisma/client";

export type ExtractPageInput = {
  claimId: string;
  pageId: string;
  mimeType: string;
  // A single page: a one-page PDF or an image.
  bytes: Uint8Array;
};

// Classifies one page and extracts its structured fields with the vision model.
export async function extractPage(input: ExtractPageInput): Promise<PageExtraction> {
  void input;
  throw new Error("extractPage not implemented");
}

// Merges per-page extractions into one claim-level view, choosing a source page for each field.
export function mergeFacts(claim: Claim, pages: Page[]): Omit<ClaimFacts, "member"> {
  void claim;
  void pages;
  throw new Error("mergeFacts not implemented");
}

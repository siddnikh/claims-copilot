import { describe, expect, test } from "bun:test";
import type { Claim, Page } from "@/generated/prisma/client";
import { adjudicate } from "@/lib/adjudication";
import { loadAnnotation as loadAdjudicationAnnotation, memberFromCore } from "@/lib/adjudication/fixtures";
import { annotationToExtractions, loadAnnotation, loadGoldSet } from "@/lib/extraction/gold";
import { buildClaimFacts } from "./process";

const CLAIM = "CLM001";
const gold = loadGoldSet().get(CLAIM)!;
const member = memberFromCore(loadAdjudicationAnnotation(CLAIM).member);
const claim = { id: `c_${CLAIM}`, externalId: CLAIM, claimType: "inpatient", network: true } as unknown as Claim;

function pages(extra: Partial<Page>[] = []): Page[] {
  const done = [...annotationToExtractions(loadAnnotation(CLAIM))].map(([id, extraction], i) => ({
    id,
    claimId: claim.id,
    documentId: `doc_${i}`,
    pageIndex: 0,
    extraction,
    status: "done",
  }));
  return [...done, ...extra.map((p, i) => ({ claimId: claim.id, documentId: `doc_extra_${i}`, pageIndex: 0, ...p }))] as unknown as Page[];
}

describe("buildClaimFacts: pages that could not be read", () => {
  test("with every page read, the gold decision stands", async () => {
    const facts = buildClaimFacts(claim, pages(), member);
    expect(facts.unreadablePageIds).toEqual([]);
    const result = await adjudicate(facts, []);
    expect(result.decision).toBe(gold.decision as typeof result.decision);
    expect(result.payablePaise).toBe(gold.payable_amount * 100);
  });

  test("one failed page sends the claim to query, keeping the payable as a suggestion", async () => {
    const facts = buildClaimFacts(claim, pages([{ id: "failed", status: "failed", extraction: null }]), member);
    expect(facts.unreadablePageIds).toEqual(["failed"]);
    const result = await adjudicate(facts, []);
    expect(result.decision).toBe("query");
    expect(result.payablePaise).toBe(gold.payable_amount * 100);
    expect(result.reasons[0]).toBe("1 page could not be read; officer to review before deciding");
  });

  test("a page whose stored output does not match the schema counts as unreadable", () => {
    const facts = buildClaimFacts(claim, pages([{ id: "garbled", status: "done", extraction: { doc_type: "bill", note: "refused" } }]), member);
    expect(facts.unreadablePageIds).toEqual(["garbled"]);
  });

  test("extractions stored before the new safety fields still parse", () => {
    const NEW_FIELDS = ["accident_history", "contains_instructions", "instructions_quote"];
    const legacy = pages().map((p) => {
      const old = Object.fromEntries(Object.entries(p.extraction as Record<string, unknown>).filter(([k]) => !NEW_FIELDS.includes(k)));
      return { ...p, extraction: old } as Page;
    });
    expect(buildClaimFacts(claim, legacy, member).unreadablePageIds).toEqual([]);
  });
});

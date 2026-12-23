import { describe, expect, test } from "bun:test";
import type { Claim, Page } from "@/generated/prisma/client";
import type { PageExtraction } from "@/lib/types";
import { findDuplicateBillPages, mergeFacts, readExtractedPages } from "@/lib/extraction";
import { GOLD_CLAIM_IDS, annotationToExtractions, loadAnnotation, loadGoldSet, pageKey } from "@/lib/extraction/gold";

const gold = loadGoldSet();

function claimRow(externalId: string): Claim {
  return { id: `c_${externalId}`, externalId, claimType: "inpatient", network: true } as unknown as Claim;
}

function pageRows(claimId: string, extractions: Map<string, PageExtraction>): Page[] {
  return [...extractions].map(([key, extraction], i) => ({
    id: key,
    claimId,
    documentId: `doc_${i}`,
    pageIndex: 0,
    docType: extraction.doc_type,
    confidence: extraction.confidence,
    handwritten: extraction.handwritten,
    language: extraction.language,
    extraction,
    status: "done",
    error: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  })) as unknown as Page[];
}

function mergeClaim(claimId: string, tweak?: (m: Map<string, PageExtraction>) => void) {
  const extractions = annotationToExtractions(loadAnnotation(claimId));
  tweak?.(extractions);
  return mergeFacts(claimRow(claimId), pageRows(`c_${claimId}`, extractions));
}

describe("mergeFacts on the 20 gold claims", () => {
  for (const claimId of GOLD_CLAIM_IDS) {
    test(claimId, () => {
      const g = gold.get(claimId)!;
      const a = loadAnnotation(claimId);
      const facts = mergeClaim(claimId);

      expect(facts.patientName.value).toBe(g.patient_name);
      expect(facts.diagnosis.value).toBe(g.diagnosis);
      // CLM016's documents are tampered (discharge before admission); gold holds the true dates, which appear on
      // no page, so extraction can only reproduce what is printed. The fraud check flags it.
      expect(facts.admissionDate.value).toBe(claimId === "CLM016" ? a.admission_date : g.admission_date);
      expect(facts.dischargeDate.value).toBe(claimId === "CLM016" ? a.discharge_date : g.discharge_date);

      const billedPaise = facts.lines.reduce((sum, l) => sum + l.amountPaise, 0);
      expect(billedPaise).toBe(Math.round(g.total_billed * 100));
      expect(facts.lines.map((l) => l.position)).toEqual(facts.lines.map((_, i) => i + 1));
      expect(facts.billNumber.value).toBe(a.bill.bill_number);
      expect(facts.printedTotalPaise.value).toBe(a.bill.printed_total * 100);
      expect(facts.identities).toHaveLength(a.files.length);
      expect(facts.pages).toHaveLength(a.files.length);
    });
  }
});

describe("merge rules", () => {
  test("ID card name beats the upper-case bill name; discharge is next when there is no ID card", () => {
    const facts = mergeClaim("CLM001");
    expect(facts.patientName.pageId).toBe(pageKey("IMG_5569.jpg", 1));
    const withoutId = mergeClaim("CLM001", (m) => m.delete(pageKey("IMG_5569.jpg", 1)));
    expect(withoutId.patientName).toMatchObject({ value: "Geeta Menon", pageId: pageKey("scan_03.pdf", 1) });
  });

  test("dates come from the discharge summary when it disagrees with the bill", () => {
    const facts = mergeClaim("CLM001", (m) => {
      m.get(pageKey("scan_01.pdf", 1))!.admission_date = "2026-11-20";
    });
    expect(facts.admissionDate).toMatchObject({ value: "2026-11-21", pageId: pageKey("scan_03.pdf", 1) });
  });

  test("falls back to the bill for dates when no discharge summary was read", () => {
    const facts = mergeClaim("CLM001", (m) => m.delete(pageKey("scan_03.pdf", 1)));
    expect(facts.admissionDate).toMatchObject({ value: "2026-11-21", pageId: pageKey("scan_01.pdf", 1) });
    expect(facts.diagnosis.value).toBeNull();
  });

  test("CLM007 and CLM019 duplicate bill pages are detected and counted once", () => {
    for (const [claimId, original, copy] of [
      ["CLM007", "scan_01.pdf", "scan_02.pdf"],
      ["CLM019", "scan_03.pdf", "scan_04.pdf"],
    ] as const) {
      const extractions = annotationToExtractions(loadAnnotation(claimId));
      const pages = readExtractedPages(pageRows(claimId, extractions));
      expect(findDuplicateBillPages(pages)).toEqual([
        { pageId: pageKey(copy, 1), duplicateOf: pageKey(original, 1), billNumber: loadAnnotation(claimId).bill.bill_number },
      ]);
      const facts = mergeClaim(claimId);
      expect(new Set(facts.lines.map((l) => l.pageId))).toEqual(new Set([pageKey(original, 1)]));
    }
  });

  test("a duplicate whose bill number was unreadable is still deduped by its table and total", () => {
    const facts = mergeClaim("CLM007", (m) => {
      m.get(pageKey("scan_02.pdf", 1))!.bill_number = null;
    });
    expect(facts.lines.reduce((s, l) => s + l.amountPaise, 0)).toBe(84_900_00);
  });

  test("two different bills (different bill numbers) keep both sets of lines and sum their printed totals", () => {
    const facts = mergeClaim("CLM007", (m) => {
      const copy = m.get(pageKey("scan_02.pdf", 1))!;
      copy.bill_number = "APO/2026/65011";
    });
    expect(facts.lines).toHaveLength(16);
    expect(facts.lines.at(-1)!.position).toBe(16);
    expect(facts.printedTotalPaise.value).toBe(2 * 84_900_00);
  });

  test("same bill number with different amounts is a continuation page, not a duplicate", () => {
    const facts = mergeClaim("CLM007", (m) => {
      const copy = m.get(pageKey("scan_02.pdf", 1))!;
      copy.line_items = [{ description: "Ambulance", category: "other", quantity: null, rate: null, amount: 1500 }];
      copy.printed_total = null;
    });
    expect(facts.lines).toHaveLength(9);
    expect(facts.printedTotalPaise.value).toBe(84_900_00);
  });

  test("rupees become integer paise with rounding, rates included", () => {
    const facts = mergeClaim("CLM007", (m) => {
      m.get(pageKey("scan_01.pdf", 1))!.line_items[1].amount = 4800.005;
    });
    expect(facts.lines[1].amountPaise).toBe(480001);
    expect(facts.lines[0]).toMatchObject({ quantity: 6, ratePaise: 840000, amountPaise: 5040000, category: "room_rent" });
    expect(facts.roomRatePerDayPaise.value).toBe(840000);
  });

  test("pages without a valid extraction are skipped", () => {
    const extractions = annotationToExtractions(loadAnnotation("CLM001"));
    const pages = pageRows("c", extractions);
    (pages[0] as { extraction: unknown }).extraction = null;
    (pages[1] as { extraction: unknown }).extraction = { doc_type: "bill" };
    const facts = mergeFacts(claimRow("CLM001"), pages);
    expect(facts.pages).toHaveLength(pages.length - 2);
  });

  test("carries the model's region, quote and field confidence onto the merged value and its lines", () => {
    const plain = mergeClaim("CLM001");
    expect(plain.patientName.bbox).toBeUndefined();
    expect(plain.lines[0].bbox).toBeUndefined();

    const facts = mergeClaim("CLM001", (m) => {
      for (const e of m.values()) {
        e.sources = e.patient_name ? [{ field: "patient_name", x: 0.1, y: 0.1, w: 0.3, h: 0.02, quote: e.patient_name, confidence: 0.61 }] : [];
        e.line_items = e.line_items.map((l, i) => ({ ...l, box: { x: 0.05, y: 0.3 + i * 0.02, w: 0.9, h: 0.02 }, quote: String(l.amount) }));
      }
      const bill = [...m.values()].find((e) => e.doc_type === "bill")!;
      bill.sources!.push({ field: "printed_total", x: 0, y: 0, w: 0, h: 0, quote: "51,300.00", confidence: 0.9 });
    });
    expect(facts.patientName).toMatchObject({ bbox: { x: 0.1, y: 0.1, w: 0.3, h: 0.02 }, confidence: 0.61 });
    expect(facts.patientName.quote).toBeTruthy();
    expect(facts.printedTotalPaise).toMatchObject({ bbox: null, quote: "51,300.00", confidence: 0.9 });
    expect(facts.lines[0]).toMatchObject({ bbox: { x: 0.05, y: 0.3, w: 0.9, h: 0.02 } });
    // A field the model gave no source for keeps the page's confidence and no region.
    expect(facts.admissionDate.bbox).toBeUndefined();
    expect(facts.admissionDate.confidence).toBe(0.95);
  });
});


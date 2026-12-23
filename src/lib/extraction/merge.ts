import { PageExtractionSchema, type ClaimFacts, type DocType, type FactLine, type PageExtraction, type Sourced, type SourcedField } from "@/lib/types";
import type { Claim, Page } from "@/generated/prisma/client";
import { rupeesToPaise, sourceBox, splitDiagnosis } from "@/lib/extraction/normalize";

export type ExtractedPage = { pageId: string; docType: DocType; extraction: PageExtraction };

// Pages that finished extraction, in the caller's order, with a schema-valid extraction.
export function readExtractedPages(pages: Pick<Page, "id" | "extraction">[]): ExtractedPage[] {
  const out: ExtractedPage[] = [];
  for (const page of pages) {
    if (page.extraction === null || page.extraction === undefined) continue;
    const parsed = PageExtractionSchema.safeParse(page.extraction);
    if (!parsed.success) continue;
    out.push({ pageId: page.id, docType: parsed.data.doc_type, extraction: parsed.data });
  }
  return out;
}

// Most authoritative document type first; a later type is used only when every earlier one is null.
export const FIELD_PRIORITY = {
  patientName: ["id", "discharge", "bill", "lab", "prescription"],
  dates: ["discharge", "bill"],
  diagnosis: ["discharge", "bill", "prescription"],
  procedure: ["discharge", "bill"],
  hospital: ["bill", "discharge", "prescription", "lab"],
} satisfies Record<string, DocType[]>;

// The model's region, quote and field-level confidence for a value, when it gave them.
export function fieldSource(e: PageExtraction, field: SourcedField): Pick<Sourced<unknown>, "confidence" | "bbox" | "quote"> {
  const s = e.sources?.find((x) => x.field === field);
  if (!s) return { confidence: e.confidence };
  return { confidence: s.confidence, bbox: sourceBox(s), quote: s.quote || null };
}

export function pickField<T>(
  pages: ExtractedPage[],
  priority: readonly DocType[],
  read: (e: PageExtraction) => T | null,
  field?: SourcedField,
): Sourced<T | null> {
  for (const docType of priority) {
    for (const page of pages) {
      if (page.docType !== docType) continue;
      const value = read(page.extraction);
      if (value === null || value === undefined) continue;
      const source = field ? fieldSource(page.extraction, field) : { confidence: page.extraction.confidence };
      return { value, pageId: page.pageId, ...source };
    }
  }
  return { value: null, pageId: null };
}

const billKey = (billNumber: string | null) => (billNumber ? billNumber.toUpperCase().replace(/[^A-Z0-9]/g, "") : null);
const amountSignature = (e: PageExtraction) =>
  e.line_items
    .map((l) => rupeesToPaise(l.amount))
    .sort((a, b) => a - b)
    .join(",");

export type DuplicateBillPage = { pageId: string; duplicateOf: string; billNumber: string | null };

// A page is a duplicate when it repeats an earlier bill page's bill number and line amounts. Rescans differ in
// bytes, so this compares content. Same bill number with different amounts is a continuation page and is kept.
export function findDuplicateBillPages(pages: ExtractedPage[]): DuplicateBillPage[] {
  const seen: ExtractedPage[] = [];
  const duplicates: DuplicateBillPage[] = [];
  for (const page of pages) {
    if (page.docType !== "bill" || page.extraction.line_items.length === 0) continue;
    const key = billKey(page.extraction.bill_number);
    const sig = amountSignature(page.extraction);
    const original = seen.find((s) => {
      if (amountSignature(s.extraction) !== sig) return false;
      const other = billKey(s.extraction.bill_number);
      if (key && other) return key === other;
      // One copy's bill number unreadable: still a duplicate if the table and printed total match exactly.
      return page.extraction.line_items.length >= 2 && s.extraction.printed_total === page.extraction.printed_total;
    });
    if (original) duplicates.push({ pageId: page.pageId, duplicateOf: original.pageId, billNumber: page.extraction.bill_number });
    else seen.push(page);
  }
  return duplicates;
}

export function billPagesAfterDedupe(pages: ExtractedPage[]): ExtractedPage[] {
  const dropped = new Set(findDuplicateBillPages(pages).map((d) => d.pageId));
  return pages.filter((p) => p.docType === "bill" && !dropped.has(p.pageId));
}

export function buildLines(billPages: ExtractedPage[]): FactLine[] {
  return billPages.flatMap((page) =>
    page.extraction.line_items.map((line) => ({
      position: 0,
      description: line.description,
      category: line.category,
      quantity: line.quantity,
      ratePaise: line.rate === null ? null : rupeesToPaise(line.rate),
      amountPaise: rupeesToPaise(line.amount),
      pageId: page.pageId,
      ...(line.box !== undefined && { bbox: line.box }),
      ...(line.quote !== undefined && { quote: line.quote }),
    })),
  ).map((line, i) => ({ ...line, position: i + 1 }));
}

// One printed total per distinct bill (the last one printed, as continuation pages carry it at the end), summed.
export function printedTotal(billPages: ExtractedPage[]): Sourced<number | null> {
  const perBill = new Map<string, { paise: number; pageId: string; source: ReturnType<typeof fieldSource> }>();
  for (const page of billPages) {
    if (page.extraction.printed_total === null) continue;
    const key = billKey(page.extraction.bill_number) ?? `page:${page.pageId}`;
    perBill.set(key, { paise: rupeesToPaise(page.extraction.printed_total), pageId: page.pageId, source: fieldSource(page.extraction, "printed_total") });
  }
  const totals = [...perBill.values()];
  if (totals.length === 0) return { value: null, pageId: null };
  // The region and quote point at the first bill's total, the page pageId names.
  const { bbox, quote } = totals[0].source;
  return {
    value: totals.reduce((sum, t) => sum + t.paise, 0),
    pageId: totals[0].pageId,
    confidence: Math.min(...totals.map((t) => t.source.confidence ?? 0)),
    ...(bbox !== undefined && { bbox, quote }),
  };
}

export function mergeExtractedPages(
  claim: Pick<Claim, "id" | "externalId" | "claimType" | "network">,
  pages: ExtractedPage[],
): Omit<ClaimFacts, "member"> {
  const bills = billPagesAfterDedupe(pages);
  const fromBill = <T,>(read: (e: PageExtraction) => T | null, field?: SourcedField) => pickField(bills, ["bill"], read, field);
  const diagnosis = pickField(pages, FIELD_PRIORITY.diagnosis, (e) => splitDiagnosis(e.diagnosis).name, "diagnosis");

  return {
    claimId: claim.id,
    externalId: claim.externalId,
    claimType: claim.claimType,
    network: claim.network,
    patientName: pickField(pages, FIELD_PRIORITY.patientName, (e) => e.patient_name, "patient_name"),
    admissionDate: pickField(pages, FIELD_PRIORITY.dates, (e) => e.admission_date, "admission_date"),
    dischargeDate: pickField(pages, FIELD_PRIORITY.dates, (e) => e.discharge_date, "discharge_date"),
    diagnosis,
    procedure: pickField(pages, FIELD_PRIORITY.procedure, (e) => e.procedure, "procedure"),
    hospital: pickField(pages, FIELD_PRIORITY.hospital, (e) => e.hospital, "hospital"),
    billNumber: fromBill((e) => e.bill_number, "bill_number"),
    roomType: fromBill((e) => e.room_type),
    roomRatePerDayPaise: fromBill((e) => (e.room_rate_per_day === null ? null : rupeesToPaise(e.room_rate_per_day))),
    printedTotalPaise: printedTotal(bills),
    lines: buildLines(bills),
    identities: pages.map((p) => ({
      pageId: p.pageId,
      docType: p.docType,
      name: p.extraction.patient_name,
      age: p.extraction.patient_age,
      gender: p.extraction.patient_gender,
    })),
    pages,
  };
}

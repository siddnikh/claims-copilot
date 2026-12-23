import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DocType, LineCategory, PageExtraction } from "@/lib/types";

// Ground-truth helpers shared by the offline tests and the live scorecard script.

export const GOLD_DIR = join(process.cwd(), "data", "gold");
export const GOLD_CLAIM_IDS = Array.from({ length: 20 }, (_, i) => `CLM${String(i + 1).padStart(3, "0")}`);

export type GoldRow = {
  claim_id: string;
  decision: string;
  payable_amount: number;
  patient_name: string;
  admission_date: string;
  discharge_date: string;
  diagnosis: string;
  total_billed: number;
};

type AnnotatedLine = {
  description: string;
  category: LineCategory;
  qty: number | null;
  rate: number | null;
  amount: number;
  file: string;
  page: number;
};

export type Annotation = {
  claim_id: string;
  policy_number: string;
  files: { file: string; page: number; doc_type: DocType; handwritten: boolean; language: string; duplicate_of: string | null }[];
  patient_per_document: { file: string; page: number; name: string | null; age: number | null; gender: string | null }[];
  admission_date: string;
  discharge_date: string;
  diagnosis: string;
  procedure: string | null;
  room: { type: string; rate_per_day: number; days: number } | null;
  bill: {
    hospital: string;
    bill_number: string;
    bill_date: string;
    printed_total: number;
    line_items: AnnotatedLine[];
    line_sum: number;
  };
};

export const pageKey = (file: string, page: number) => `${file}#${page}`;

export function loadGoldSet(dir = GOLD_DIR): Map<string, GoldRow> {
  const rows = JSON.parse(readFileSync(join(dir, "gold_set_20.json"), "utf8")) as GoldRow[];
  return new Map(rows.map((r) => [r.claim_id, r]));
}

export function loadAnnotation(claimId: string, dir = GOLD_DIR): Annotation {
  return JSON.parse(readFileSync(join(dir, "annotations", `${claimId}.json`), "utf8")) as Annotation;
}

// The page extraction a perfect reader would return for each annotated page, keyed by "file#page".
// Bill pages carry the patient name in upper case, as many Indian bills print it, so merge priority is exercised.
export function annotationToExtractions(a: Annotation): Map<string, PageExtraction> {
  const out = new Map<string, PageExtraction>();
  for (const f of a.files) {
    const key = pageKey(f.file, f.page);
    const who = a.patient_per_document.find((p) => p.file === f.file && p.page === f.page);
    const linesFrom = f.duplicate_of ?? key;
    const isBill = f.doc_type === "bill";
    const isDischarge = f.doc_type === "discharge";
    const name = who?.name ?? null;
    out.set(key, {
      doc_type: f.doc_type,
      confidence: 0.95,
      handwritten: f.handwritten,
      language: f.language,
      patient_name: name && isBill ? name.toUpperCase() : name,
      patient_age: who?.age ?? null,
      patient_gender: who?.gender ?? null,
      policy_number: isBill || f.doc_type === "id" ? a.policy_number : null,
      hospital: isBill || isDischarge ? a.bill.hospital : null,
      admission_date: isBill || isDischarge ? a.admission_date : null,
      discharge_date: isBill || isDischarge ? a.discharge_date : null,
      document_date: isBill ? a.bill.bill_date : f.doc_type === "prescription" ? a.discharge_date : null,
      diagnosis: isDischarge ? a.diagnosis : null,
      procedure: isDischarge ? a.procedure : null,
      bill_number: isBill ? a.bill.bill_number : null,
      room_type: isBill && a.room ? a.room.type : null,
      room_rate_per_day: isBill && a.room ? a.room.rate_per_day : null,
      printed_total: isBill ? a.bill.printed_total : null,
      line_items: isBill
        ? a.bill.line_items
            .filter((l) => pageKey(l.file, l.page) === linesFrom)
            .map((l) => ({ description: l.description, category: l.category, quantity: l.qty, rate: l.rate, amount: l.amount }))
        : [],
      notes: null,
      accident_history: null,
      contains_instructions: false,
      instructions_quote: null,
    });
  }
  return out;
}

// Amounts the annotator counted once, in rupees: the reference for line-item recall.
export const goldLineAmounts = (a: Annotation) => a.bill.line_items.map((l) => l.amount);

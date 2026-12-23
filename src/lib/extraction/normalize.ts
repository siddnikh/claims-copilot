import type { LineCategory, PageExtraction } from "@/lib/types";

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

const DEVANAGARI_DIGITS = "०१२३४५६७८९";
const toAsciiDigits = (s: string) => s.replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));

const monthOf = (word: string): number | undefined => {
  const w = word.toLowerCase();
  return MONTHS[w.slice(0, 4)] ?? MONTHS[w.slice(0, 3)];
};

function isoIfValid(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Day-first, as Indian documents print dates. Returns null when the text is not a real calendar date.
export function normalizeDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = toAsciiDigits(raw).trim().replace(/(\d)(st|nd|rd|th)\b/gi, "$1");
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (m) return isoIfValid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{2}|\d{4})$/);
  if (m) return isoIfValid(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[-/.\s]+([A-Za-z]{3,9})\.?[-/.,\s]+(\d{2}|\d{4})$/);
  if (m && monthOf(m[2])) return isoIfValid(+m[3], monthOf(m[2])!, +m[1]);
  m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && monthOf(m[1])) return isoIfValid(+m[3], monthOf(m[1])!, +m[2]);
  return null;
}

// Parses rupee amounts as printed on Indian bills: "Rs. 1,23,456.00", "₹ 5,000/-", "INR 1000". Null when unreadable.
export function parseAmount(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.round(raw * 100) / 100 : null;
  let s = toAsciiDigits(raw).trim();
  const negative = /^\(.*\)$/.test(s) || /^-/.test(s) || /\bCr\b/i.test(s);
  s = s
    .replace(/^(rs\.?|inr|₹|rupees)\s*/i, "")
    .replace(/\/-\s*$/, "")
    .replace(/[()\s,₹-]/g, "")
    .replace(/(dr|cr)$/i, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const value = Math.round(Number(s) * 100) / 100;
  return negative ? -value : value;
}

export const rupeesToPaise = (rupees: number) => Math.round(rupees * 100);

// Aadhaar numbers may not be stored or shown in full: keep only the last 4 digits.
const AADHAAR = /(?<![\p{L}\p{N}])[0-9०-९]{4}[ -]?[0-9०-९]{4}[ -]?([0-9०-९]{4})(?![\p{L}\p{N}])/gu;
export const maskAadhaar = (s: string) => s.replace(AADHAAR, "XXXX XXXX $1");

const cleanText = (s: string | null | undefined): string | null => {
  if (s === null || s === undefined) return null;
  const t = maskAadhaar(s.replace(/\s+/g, " ").trim());
  return t === "" || /^(n\/?a|nil|null|none|-+)$/i.test(t) ? null : t;
};

const HONORIFIC = /^(mr|mrs|ms|miss|shri|sri|smt|kumari|kum|master|baby|dr)\.?\s+/i;
export function normalizeName(s: string | null | undefined): string | null {
  const t = cleanText(s);
  return t ? cleanText(t.replace(HONORIFIC, "")) : null;
}

export function normalizeGender(s: string | null | undefined): string | null {
  const t = cleanText(s)?.toLowerCase();
  if (!t) return null;
  if (/^(m|male|पुरुष)$/.test(t)) return "M";
  if (/^(f|female|महिला|स्त्री)$/.test(t)) return "F";
  if (/^(o|other|transgender|t)$/.test(t)) return "O";
  return cleanText(s);
}

// Keyword rules win over the model for 5.1 non-payables: misfiling one as payable overpays the claim.
const NON_PAYABLE = /admission kit|toiletr|attendant|documentation|medical record|registration|telephone|glove|cosmetic|laundry|food for|diet.*(attendant|relative)/i;
const KEYWORD_CATEGORY: [RegExp, LineCategory][] = [
  [/\b(icu|iccu|nicu|picu|hdu|intensive care)\b/i, "icu"],
  [/room|bed charge|ward/i, "room_rent"],
  [/nursing/i, "nursing"],
  [/surgeon|surgery fee|operating fee/i, "surgeon"],
  [/an(a)?esthe/i, "anaesthetist"],
  [/\bot\b|operation theat/i, "ot"],
  [/doctor|consult|physician|visit|rmo/i, "doctor"],
  [/implant|\biol\b|stent|plate|screw/i, "implant"],
  [/pharma|medicine|drug/i, "pharmacy"],
  [/diagnos|lab|patholog|radiolog|x-?ray|scan|\bct\b|mri|ultrasound|usg|investigation/i, "diagnostic"],
  [/consumable|surgical suppl|disposable/i, "consumable"],
];

export function reconcileCategory(description: string, modelCategory: LineCategory): LineCategory {
  if (NON_PAYABLE.test(description)) return "non_payable";
  if (modelCategory !== "other") return modelCategory;
  return KEYWORD_CATEGORY.find(([re]) => re.test(description))?.[1] ?? "other";
}

// Strips a trailing ICD-10 code: "Pneumonia (J18.9)" -> { name: "Pneumonia", icd10: "J18.9" }.
export function splitDiagnosis(raw: string | null | undefined): { name: string | null; icd10: string | null } {
  const t = cleanText(raw);
  if (!t) return { name: null, icd10: null };
  const m = t.match(/^(.*?)[\s,:-]*[([]\s*(?:ICD(?:-?10)?[:\s]*)?([A-TV-Z]\d{2}(?:\.\d{1,4})?)\s*[)\]]\s*$/i);
  return m ? { name: cleanText(m[1]), icd10: m[2].toUpperCase() } : { name: t, icd10: null };
}

const appendNote = (notes: string | null, note: string) => (notes ? `${notes}; ${note}` : note);

// Deterministic clean-up after the model: ISO dates, finite rupee amounts, trimmed strings, safe categories.
export function normalizeExtraction(raw: PageExtraction): PageExtraction {
  let notes = cleanText(raw.notes);
  const date = (field: "admission_date" | "discharge_date" | "document_date") => {
    const value = cleanText(raw[field]);
    const iso = normalizeDate(value);
    if (value && !iso) notes = appendNote(notes, `unparsed ${field}: ${value}`);
    return iso;
  };
  const amount = (v: number | null) => parseAmount(v);

  const line_items =
    raw.doc_type === "bill"
      ? raw.line_items
          .map((l) => ({
            description: cleanText(l.description) ?? "",
            category: reconcileCategory(l.description, l.category),
            quantity: l.quantity === null || !Number.isFinite(l.quantity) ? null : l.quantity,
            rate: amount(l.rate),
            amount: amount(l.amount),
          }))
          .filter((l): l is typeof l & { amount: number } => l.amount !== null && !(l.amount === 0 && l.description === ""))
      : [];

  const age = raw.patient_age;
  const accidentQuote = raw.doc_type === "discharge" ? cleanText(raw.accident_history?.quote) : null;
  const containsInstructions = raw.contains_instructions === true;
  return {
    doc_type: raw.doc_type,
    confidence: Math.min(1, Math.max(0, Number.isFinite(raw.confidence) ? raw.confidence : 0)),
    handwritten: raw.handwritten,
    language: cleanText(raw.language)?.toLowerCase() ?? "en",
    patient_name: normalizeName(raw.patient_name),
    patient_age: age !== null && Number.isFinite(age) && age >= 0 && age < 130 ? Math.round(age) : null,
    patient_gender: normalizeGender(raw.patient_gender),
    policy_number: cleanText(raw.policy_number)?.replace(/\s+/g, "").toUpperCase() ?? null,
    hospital: cleanText(raw.hospital),
    admission_date: date("admission_date"),
    discharge_date: date("discharge_date"),
    document_date: date("document_date"),
    diagnosis: cleanText(raw.diagnosis),
    procedure: cleanText(raw.procedure),
    bill_number: cleanText(raw.bill_number)?.replace(/\s+/g, "") ?? null,
    room_type: cleanText(raw.room_type)?.toLowerCase() ?? null,
    room_rate_per_day: amount(raw.room_rate_per_day),
    printed_total: amount(raw.printed_total),
    line_items,
    notes,
    // A stated accident without the printed sentence is not evidence.
    accident_history: accidentQuote ? { stated: raw.accident_history?.stated === true, quote: accidentQuote } : null,
    contains_instructions: containsInstructions,
    instructions_quote: containsInstructions ? (cleanText(raw.instructions_quote)?.slice(0, 200) ?? null) : null,
  };
}

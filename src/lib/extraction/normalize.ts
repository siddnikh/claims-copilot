import type { Box, FieldSource, LineCategory, PageExtraction } from "@/lib/types";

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

const MIN_BOX_SIDE = 0.003;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

// A usable region in page fractions, or null: values outside 0-1 (pixels, or a guess off the page) are not trusted.
export function normalizeBox(b: Box | null | undefined): Box | null {
  if (!b) return null;
  const { x, y, w, h } = b;
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (x < -0.01 || y < -0.01 || x + w > 1.01 || y + h > 1.01) return null;
  const box = { x: clamp01(x), y: clamp01(y), w: clamp01(Math.min(w, 1 - clamp01(x))), h: clamp01(Math.min(h, 1 - clamp01(y))) };
  if (box.w < MIN_BOX_SIDE || box.h < MIN_BOX_SIDE) return null;
  const round = (n: number) => Math.round(n * 10_000) / 10_000;
  return { x: round(box.x), y: round(box.y), w: round(box.w), h: round(box.h) };
}

// Stored sources keep the wire shape so every stored extraction still parses as one; an unplaced value has a 0 box.
export const sourceBox = (s: Pick<FieldSource, "x" | "y" | "w" | "h">): Box | null => (s.w > 0 && s.h > 0 ? { x: s.x, y: s.y, w: s.w, h: s.h } : null);

const QUOTE_MAX = 200;
const cleanQuote = (s: string | null | undefined) => cleanText(s)?.slice(0, QUOTE_MAX) ?? null;

function normalizeSources(sources: FieldSource[], kept: PageExtraction, pageConfidence: number): FieldSource[] {
  const out: FieldSource[] = [];
  for (const s of sources) {
    if (kept[s.field] === null || out.some((o) => o.field === s.field)) continue;
    const box = normalizeBox(s);
    const quote = cleanQuote(s.quote);
    if (!box && !quote) continue;
    out.push({
      field: s.field,
      ...(box ?? { x: 0, y: 0, w: 0, h: 0 }),
      quote: quote ?? "",
      confidence: Number.isFinite(s.confidence) ? clamp01(s.confidence) : pageConfidence,
    });
  }
  return out;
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
            ...(l.box !== undefined && { box: normalizeBox(l.box) }),
            ...(l.quote !== undefined && { quote: cleanQuote(l.quote) }),
          }))
          .filter((l): l is typeof l & { amount: number } => l.amount !== null && !(l.amount === 0 && l.description === ""))
      : [];

  const age = raw.patient_age;
  const accidentQuote = raw.doc_type === "discharge" ? cleanText(raw.accident_history?.quote) : null;
  const containsInstructions = raw.contains_instructions === true;
  const confidence = Math.min(1, Math.max(0, Number.isFinite(raw.confidence) ? raw.confidence : 0));
  const out: PageExtraction = {
    doc_type: raw.doc_type,
    confidence,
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
  if (raw.sources !== undefined) out.sources = normalizeSources(raw.sources, out, confidence);
  return out;
}

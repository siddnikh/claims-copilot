// Comparison rules for scoring. Deliberately independent of src/lib/extraction/normalize.ts: if the
// evaluator reused the pipeline's own normalisers, a normaliser bug would be invisible to the evals.

export const EVAL_FIELDS = ["patient_name", "admission_date", "discharge_date", "diagnosis", "total_billed"] as const;
export type EvalField = (typeof EVAL_FIELDS)[number];
export type FieldValue = string | number | null | undefined;

const HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "smt", "shri", "sri", "kumari", "dr", "master", "baby"]);

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);

// Case, punctuation and whitespace are ignored, and leading honorifics are dropped ("MR. GEETA  MENON" = "Geeta Menon").
export function normalizeNameForEval(value: FieldValue): string | null {
  if (value === null || value === undefined) return null;
  const w = words(String(value));
  while (w.length > 1 && HONORIFICS.has(w[0])) w.shift();
  return w.length ? w.join(" ") : null;
}

// Accepts YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY and DD.MM.YYYY (Indian day-first order) and returns ISO, or null.
export function normalizeDateForEval(value: FieldValue): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T.*)?$/.exec(s);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else return null;
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Rupees as a number; accepts "₹1,23,456.00", "Rs. 1,23,456" and plain numbers.
export function normalizeAmountForEval(value: FieldValue): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const n = Number(String(value).replace(/rs\.?|inr|₹|,|\s/gi, ""));
  return Number.isFinite(n) ? n : null;
}

const DIAGNOSIS_STOPWORDS = new Set(["of", "the", "a", "an", "and", "with", "left", "right", "acute"]);

export function diagnosisTokens(value: FieldValue): string[] {
  if (value === null || value === undefined) return [];
  // Drop ICD-10 codes and anything in brackets: "Pneumonia (J18.9)" -> "pneumonia".
  const stripped = String(value)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\b[A-Z]\d{2}(?:\.\d{1,4})?\b/g, " ");
  return words(stripped).filter((w) => !DIAGNOSIS_STOPWORDS.has(w));
}

// 1 - Levenshtein distance / longer length, 0..1. One wrong letter in "pneumonia" scores 0.89.
export function editSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

export const DIAGNOSIS_SIMILARITY_THRESHOLD = 0.85;

// A diagnosis matches when, after dropping codes, brackets, case, punctuation and filler words, either every
// expected word appears in the prediction ("Cataract" vs "Senile cataract, right eye"), or the two strings are
// near-identical (edit similarity >= 0.85, which absorbs an OCR typo such as "Pneumonla"). Acute/left/right are filler
// because the gold set omits them. A prediction with extra words still matches; one missing a gold word does not.
export function diagnosisMatches(predicted: FieldValue, expected: FieldValue): boolean {
  const p = diagnosisTokens(predicted);
  const e = diagnosisTokens(expected);
  if (!p.length || !e.length) return false;
  const ps = new Set(p);
  if (e.every((w) => ps.has(w))) return true;
  return editSimilarity(p.join(" "), e.join(" ")) >= DIAGNOSIS_SIMILARITY_THRESHOLD;
}

// Billed totals match within ₹1 (rounding of paise on printed bills).
export const AMOUNT_TOLERANCE_RUPEES = 1;

export function fieldMatches(field: EvalField, predicted: FieldValue, expected: FieldValue): boolean {
  if (predicted === null || predicted === undefined || expected === null || expected === undefined) return false;
  switch (field) {
    case "patient_name":
      return normalizeNameForEval(predicted) !== null && normalizeNameForEval(predicted) === normalizeNameForEval(expected);
    case "admission_date":
    case "discharge_date":
      return normalizeDateForEval(predicted) !== null && normalizeDateForEval(predicted) === normalizeDateForEval(expected);
    case "diagnosis":
      return diagnosisMatches(predicted, expected);
    case "total_billed": {
      const p = normalizeAmountForEval(predicted);
      const e = normalizeAmountForEval(expected);
      return p !== null && e !== null && Math.abs(p - e) < AMOUNT_TOLERANCE_RUPEES;
    }
  }
}

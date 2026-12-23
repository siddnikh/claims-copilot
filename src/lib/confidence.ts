// Page-level only: the reading model's own estimate for the whole page, not a measured accuracy.
// Thresholds are configuration, to be reset from shadow-mode data.
export const CONFIDENCE_HIGH = 0.9;
export const CONFIDENCE_CHECK = 0.7;

export type ConfidenceBandName = "high" | "check" | "low";

export type ConfidenceInput = {
  confidence: number | null | undefined;
  handwritten?: boolean | null;
  language?: string | null;
  // A deterministic check failed on this page (e.g. bill lines don't add up to the printed total).
  ruleFlagged?: boolean;
};

export function confidenceBand({ confidence, handwritten, language, ruleFlagged }: ConfidenceInput): ConfidenceBandName {
  const base: ConfidenceBandName =
    confidence == null || confidence < CONFIDENCE_CHECK ? "low" : confidence < CONFIDENCE_HIGH ? "check" : "high";
  const forceCheck = Boolean(handwritten) || isNonEnglish(language) || Boolean(ruleFlagged);
  return base === "high" && forceCheck ? "check" : base;
}

function isNonEnglish(language: string | null | undefined) {
  if (!language) return false;
  const l = language.toLowerCase();
  return !(l === "en" || l === "english" || l.startsWith("en-"));
}

export function confidenceTooltip(confidence: number | null | undefined): string {
  if (confidence == null) return "No reading confidence was recorded for this page.";
  return `Reading confidence ${confidence.toFixed(2)}: the model's own estimate for this whole page. Not a measured accuracy.`;
}

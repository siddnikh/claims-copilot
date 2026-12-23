import { describe, expect, test } from "bun:test";
import { aggregate, confusionMatrix, costSummary, distribution, lineItemRecall, percentile, prf, scoreField, scoreFraud } from "./metrics";
import { editSimilarity, diagnosisMatches, fieldMatches, normalizeAmountForEval, normalizeDateForEval, normalizeNameForEval } from "./normalize";
import type { CallRecord, ClaimRun, EvalCase } from "./types";

describe("normalisation", () => {
  test("names ignore case, punctuation, spacing and leading honorifics", () => {
    expect(normalizeNameForEval("  MR.  GEETA   menon ")).toBe("geeta menon");
    expect(normalizeNameForEval("Smt. Lalitha Bhatt")).toBe("lalitha bhatt");
    expect(fieldMatches("patient_name", "GEETA MENON", "Geeta Menon")).toBe(true);
    expect(fieldMatches("patient_name", "Geeta Menon", "Geeta Menen")).toBe(false);
    // A lone honorific-looking word is kept, so "Dr" is not erased into an empty match.
    expect(normalizeNameForEval("Dr")).toBe("dr");
  });

  test("dates accept ISO and day-first formats and reject impossible dates", () => {
    expect(normalizeDateForEval("2026-11-21")).toBe("2026-11-21");
    expect(normalizeDateForEval("21/11/2026")).toBe("2026-11-21");
    expect(normalizeDateForEval("1-2-2026")).toBe("2026-02-01");
    expect(normalizeDateForEval("31/02/2026")).toBeNull();
    expect(normalizeDateForEval("Nov 21")).toBeNull();
    expect(fieldMatches("admission_date", "21.11.2026", "2026-11-21")).toBe(true);
  });

  test("amounts parse rupee strings and match within ₹1", () => {
    expect(normalizeAmountForEval("₹1,23,456.50")).toBe(123456.5);
    expect(normalizeAmountForEval("Rs. 51,950")).toBe(51950);
    expect(fieldMatches("total_billed", "51,950.40", 51950)).toBe(true);
    expect(fieldMatches("total_billed", 51951, 51950)).toBe(false);
  });

  test("diagnosis: codes and filler dropped, every gold word required, typos tolerated", () => {
    expect(diagnosisMatches("Pneumonia (J18.9)", "Pneumonia")).toBe(true);
    expect(diagnosisMatches("Senile cataract, right eye", "Cataract")).toBe(true);
    expect(diagnosisMatches("Distal radius fracture", "Fracture of radius")).toBe(true);
    expect(diagnosisMatches("Acute appendicitis", "Acute appendicitis")).toBe(true);
    expect(diagnosisMatches("Pneumonla", "Pneumonia")).toBe(true);
    expect(diagnosisMatches("Dengue", "Dengue fever")).toBe(false);
    expect(diagnosisMatches("Typhoid fever", "Dengue fever")).toBe(false);
    expect(diagnosisMatches(null, "Dengue fever")).toBe(false);
    expect(editSimilarity("abc", "abc")).toBe(1);
    expect(editSimilarity("pneumonla", "pneumonia")).toBeCloseTo(8 / 9);
    expect(diagnosisMatches("Typhoid", "Typhus")).toBe(false);
  });
});

describe("field scoring", () => {
  test("slot-filling convention: right = TP, wrong = FP + FN, missing = FN", () => {
    expect(scoreField("patient_name", "Geeta Menon", "Geeta Menon")).toEqual({ tp: 1, fp: 0, fn: 0, match: true });
    expect(scoreField("patient_name", "Someone Else", "Geeta Menon")).toEqual({ tp: 0, fp: 1, fn: 1, match: false });
    expect(scoreField("patient_name", null, "Geeta Menon")).toEqual({ tp: 0, fp: 0, fn: 1, match: false });
    expect(scoreField("patient_name", "", "Geeta Menon")).toEqual({ tp: 0, fp: 0, fn: 1, match: false });
  });

  test("prf handles empty denominators", () => {
    expect(prf({ tp: 0, fp: 0, fn: 0 })).toEqual({ tp: 0, fp: 0, fn: 0, precision: null, recall: null, f1: null });
    expect(prf({ tp: 3, fp: 1, fn: 1 }).f1).toBeCloseTo(0.75);
    expect(prf({ tp: 0, fp: 2, fn: 2 }).f1).toBe(0);
  });
});

describe("line items", () => {
  test("each gold amount is matched at most once", () => {
    expect(lineItemRecall([100, 100, 250], [100, 250, 250, 999])).toEqual({ gold: 3, predicted: 4, matched: 2, extra: 2, recall: 2 / 3 });
    expect(lineItemRecall([], [5]).recall).toBeNull();
  });
});

describe("fraud", () => {
  test("per-flag counts and exact match", () => {
    const s = scoreFraud(["total_mismatch"], ["total_mismatch", "duplicate_bill", "made_up"]);
    expect(s.perFlag.total_mismatch).toEqual({ tp: 1, fp: 0, fn: 0 });
    expect(s.perFlag.duplicate_bill).toEqual({ tp: 0, fp: 1, fn: 0 });
    expect(s.perFlag.impossible_dates).toEqual({ tp: 0, fp: 0, fn: 0 });
    expect(s.unknown).toEqual(["made_up"]);
    expect(s.exact).toBe(false);
    expect(scoreFraud([], []).exact).toBe(true);
  });
});

describe("decisions", () => {
  test("confusion matrix puts missing or invalid predictions in 'none'", () => {
    const m = confusionMatrix([
      { expected: "approve", predicted: "approve" },
      { expected: "approve", predicted: "partial" },
      { expected: "query", predicted: null },
      { expected: "query", predicted: "maybe" },
    ]);
    expect(m.approve).toEqual({ approve: 1, partial: 1, reject: 0, query: 0, none: 0 });
    expect(m.query.none).toBe(2);
    expect(m.reject.approve).toBe(0);
  });
});

describe("latency and cost", () => {
  test("nearest-rank percentiles", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([5], 95)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(distribution([10, 20, 31])).toEqual({ n: 3, mean: 20.3, p50: 20, p95: 31, max: 31 });
  });

  test("cost converts USD to INR at the given rate and splits by step", () => {
    const call = (step: string, costUsd: number, ok = true): CallRecord => ({ step, model: "m", costUsd, inputTokens: 10, outputTokens: 5, cacheReadTokens: 1, latencyMs: 100, ok });
    const c = costSummary([call("page.extract", 0.1), call("page.extract", 0.2, false), call("clause", 0.1)], 2, 90);
    expect(c.usd).toBeCloseTo(0.4);
    expect(c.inr).toBeCloseTo(36);
    expect(c.inrPerClaim).toBeCloseTo(18);
    expect(c.failedCalls).toBe(1);
    expect(c.byStep["page.extract"].calls).toBe(2);
    expect(c.byStep["page.extract"].inr).toBeCloseTo(27);
    expect(c.inputTokens).toBe(30);
  });
});

describe("aggregate", () => {
  const mkCase = (id: string, decision: "approve" | "partial" | "query", payable: number, flags: EvalCase["expected"]["fraud_flags"] = []): EvalCase => ({
    claim_id: id,
    source: "test",
    policy_number: null,
    claim_type: "inpatient",
    network: true,
    expected: {
      decision,
      payable_amount: payable,
      fields: { patient_name: "A B", admission_date: "2026-01-01", discharge_date: "2026-01-03", diagnosis: "Pneumonia", total_billed: 1000 },
      fraud_flags: flags,
      line_amounts: [600, 400],
    },
    annotation_path: null,
    files: [],
    note: null,
  });
  const mkRun = (id: string, decision: string | null, payable: number | null, over: Partial<ClaimRun["prediction"]> = {}, calls: CallRecord[] | null = []): ClaimRun => ({
    claim_id: id,
    prediction: {
      status: decision ? "ready" : "failed",
      decision,
      payable_amount: payable,
      fields: { patient_name: "a  b", admission_date: "01/01/2026", discharge_date: "2026-01-03", diagnosis: "Pneumonia (J18.9)", total_billed: 1000 },
      fraud_flags: [],
      line_amounts: [600, 400],
      ruleset_version: "r1",
      error: null,
      ...over,
    },
    timings: { downloadMs: 1, pageExtractionMs: [2, 4], adjudicationMs: 3, totalMs: 10, source: "in_process" },
    calls,
    notes: [],
  });

  test("combines per-claim scores", () => {
    const cases = [mkCase("A", "approve", 1000), mkCase("B", "partial", 800), mkCase("C", "query", 500, ["total_mismatch"])];
    const runs = [
      mkRun("A", "approve", 1000),
      mkRun("B", "approve", 1000, { fields: { patient_name: "Wrong", admission_date: null, discharge_date: "2026-01-03", diagnosis: "Pneumonia", total_billed: 1000 }, line_amounts: [600] }),
      mkRun("C", null, null),
    ];
    const a = aggregate(cases, runs, 80);
    expect(a.claims).toBe(3);
    expect(a.failed).toBe(1);
    expect(a.decision.accuracy).toBeCloseTo(1 / 3);
    expect(a.decision.confusion.partial.approve).toBe(1);
    expect(a.decision.confusion.query.none).toBe(1);
    expect(a.payable).toMatchObject({ scored: 2, exactMatch: 1, meanAbsError: 100, maxAbsError: 200 });
    expect(a.fields.patient_name).toMatchObject({ tp: 2, fp: 1, fn: 1 });
    expect(a.fields.admission_date).toMatchObject({ tp: 2, fp: 0, fn: 1 });
    expect(a.lineItems).toMatchObject({ claims: 3, gold: 6, matched: 5, recall: 5 / 6 });
    expect(a.fraud.perFlag.total_mismatch).toMatchObject({ tp: 0, fn: 1, recall: 0, precision: null });
    expect(a.fraud.exactClaims).toBe(2);
    expect(a.cost?.calls).toBe(0);
    expect(a.latencyMs.pageExtraction).toMatchObject({ n: 6, max: 4 });
  });

  test("cost is unknown only when no run could see model calls", () => {
    const a = aggregate([mkCase("A", "approve", 1000)], [mkRun("A", "approve", 1000, {}, null)]);
    expect(a.cost).toBeNull();
  });
});

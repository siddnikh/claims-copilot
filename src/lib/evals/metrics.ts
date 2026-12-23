import { DECISIONS, FRAUD_FLAGS } from "@/lib/types";
import { EVAL_FIELDS, fieldMatches, type EvalField } from "./normalize";
import type { CallRecord, ClaimRun, EvalCase } from "./types";

export const DEFAULT_USD_TO_INR = 85;
// Line amounts match to the paisa.
const LINE_TOLERANCE_RUPEES = 0.005;
const PAYABLE_EXACT_TOLERANCE_RUPEES = 0.005;

export type Counts = { tp: number; fp: number; fn: number };
export type Prf = Counts & { precision: number | null; recall: number | null; f1: number | null };

const ratio = (num: number, den: number) => (den === 0 ? null : num / den);

export function prf({ tp, fp, fn }: Counts): Prf {
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const f1 = precision === null || recall === null ? null : precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { tp, fp, fn, precision, recall, f1 };
}

const add = (a: Counts, b: Counts): Counts => ({ tp: a.tp + b.tp, fp: a.fp + b.fp, fn: a.fn + b.fn });
const ZERO: Counts = { tp: 0, fp: 0, fn: 0 };

// Slot-filling convention: a correct value is a TP; a wrong value is both an FP (it asserted something false)
// and an FN (the true value was not found); a missing value is an FN only.
export function scoreField(field: EvalField, predicted: unknown, expected: unknown): Counts & { match: boolean } {
  const present = predicted !== null && predicted !== undefined && predicted !== "";
  const match = present && fieldMatches(field, predicted as string | number, expected as string | number);
  if (match) return { tp: 1, fp: 0, fn: 0, match };
  return { tp: 0, fp: present ? 1 : 0, fn: 1, match };
}

// Multiset match of amounts: each gold amount can be claimed by at most one predicted line.
export function lineItemRecall(gold: number[], predicted: number[]) {
  const remaining = [...predicted];
  let matched = 0;
  for (const amount of gold) {
    const i = remaining.findIndex((p) => Math.abs(p - amount) < LINE_TOLERANCE_RUPEES);
    if (i >= 0) {
      matched++;
      remaining.splice(i, 1);
    }
  }
  return { gold: gold.length, predicted: predicted.length, matched, extra: remaining.length, recall: ratio(matched, gold.length) };
}

export function scoreFraud(expected: readonly string[], predicted: readonly string[]) {
  const e = new Set(expected);
  const p = new Set(predicted);
  const perFlag = Object.fromEntries(
    FRAUD_FLAGS.map((flag) => [flag, { tp: +(e.has(flag) && p.has(flag)), fp: +(!e.has(flag) && p.has(flag)), fn: +(e.has(flag) && !p.has(flag)) }]),
  ) as Record<string, Counts>;
  const unknown = [...p].filter((f) => !(FRAUD_FLAGS as readonly string[]).includes(f));
  return { perFlag, unknown, exact: e.size === p.size && [...e].every((f) => p.has(f)) };
}

export const DECISION_LABELS = [...DECISIONS, "none"] as const;
export type ConfusionMatrix = Record<string, Record<string, number>>;

// Rows are expected decisions, columns predicted ("none" = no decision, e.g. the claim failed).
export function confusionMatrix(pairs: { expected: string; predicted: string | null }[]): ConfusionMatrix {
  const m: ConfusionMatrix = Object.fromEntries(DECISIONS.map((e) => [e, Object.fromEntries(DECISION_LABELS.map((p) => [p, 0]))]));
  for (const { expected, predicted } of pairs) {
    const col = predicted && (DECISIONS as readonly string[]).includes(predicted) ? predicted : "none";
    m[expected] ??= Object.fromEntries(DECISION_LABELS.map((p) => [p, 0]));
    m[expected][col]++;
  }
  return m;
}

// Nearest-rank percentile.
export function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

export function distribution(xs: number[]) {
  if (!xs.length) return { n: 0, mean: null, p50: null, p95: null, max: null };
  return {
    n: xs.length,
    mean: Math.round((10 * xs.reduce((a, b) => a + b, 0)) / xs.length) / 10,
    p50: percentile(xs, 50),
    p95: percentile(xs, 95),
    max: Math.max(...xs),
  };
}

export function costSummary(calls: CallRecord[], claims: number, usdToInr: number) {
  const usd = calls.reduce((s, c) => s + c.costUsd, 0);
  const byStep: Record<string, { calls: number; usd: number; inr: number }> = {};
  for (const c of calls) {
    byStep[c.step] ??= { calls: 0, usd: 0, inr: 0 };
    byStep[c.step].calls++;
    byStep[c.step].usd += c.costUsd;
    byStep[c.step].inr += c.costUsd * usdToInr;
  }
  return {
    usdToInr,
    calls: calls.length,
    failedCalls: calls.filter((c) => !c.ok).length,
    usd,
    inr: usd * usdToInr,
    usdPerClaim: claims ? usd / claims : null,
    inrPerClaim: claims ? (usd * usdToInr) / claims : null,
    inputTokens: calls.reduce((s, c) => s + c.inputTokens, 0),
    outputTokens: calls.reduce((s, c) => s + c.outputTokens, 0),
    cacheReadTokens: calls.reduce((s, c) => s + c.cacheReadTokens, 0),
    byStep,
  };
}

export type ClaimScore = ReturnType<typeof scoreClaim>;

export function scoreClaim(c: EvalCase, run: ClaimRun) {
  const p = run.prediction;
  const fields = Object.fromEntries(
    EVAL_FIELDS.map((f) => {
      const s = scoreField(f, p.fields[f], c.expected.fields[f]);
      return [f, { predicted: p.fields[f] ?? null, expected: c.expected.fields[f], match: s.match, tp: s.tp, fp: s.fp, fn: s.fn }];
    }),
  ) as Record<EvalField, { predicted: unknown; expected: unknown; match: boolean } & Counts>;
  const payableError = p.payable_amount === null ? null : Math.abs(p.payable_amount - c.expected.payable_amount);
  const fraud = scoreFraud(c.expected.fraud_flags, p.fraud_flags);
  return {
    claim_id: c.claim_id,
    source: c.source,
    status: p.status,
    error: p.error,
    fields,
    lines: c.expected.line_amounts && p.line_amounts ? lineItemRecall(c.expected.line_amounts, p.line_amounts) : null,
    decision: { expected: c.expected.decision, predicted: p.decision, match: p.decision === c.expected.decision },
    payable: {
      expected: c.expected.payable_amount,
      predicted: p.payable_amount,
      absError: payableError,
      exact: payableError !== null && payableError < PAYABLE_EXACT_TOLERANCE_RUPEES,
    },
    fraud: { expected: c.expected.fraud_flags, predicted: p.fraud_flags, exact: fraud.exact, perFlag: fraud.perFlag, unknown: fraud.unknown },
    ruleset_version: p.ruleset_version,
    timings: run.timings,
    costUsd: run.calls === null ? null : run.calls.reduce((s, x) => s + x.costUsd, 0),
    notes: run.notes,
  };
}

export function aggregate(cases: EvalCase[], runs: ClaimRun[], usdToInr = DEFAULT_USD_TO_INR) {
  const byId = new Map(runs.map((r) => [r.claim_id, r]));
  const scored = cases.filter((c) => byId.has(c.claim_id)).map((c) => scoreClaim(c, byId.get(c.claim_id)!));
  const n = scored.length;

  const fields = Object.fromEntries(
    EVAL_FIELDS.map((f) => [f, prf(scored.reduce((acc, s) => add(acc, s.fields[f]), ZERO))]),
  ) as Record<EvalField, Prf>;
  const fieldsMicro = prf(EVAL_FIELDS.reduce((acc, f) => add(acc, fields[f]), ZERO));

  const withLines = scored.filter((s) => s.lines);
  const lineTotals = withLines.reduce((acc, s) => ({ gold: acc.gold + s.lines!.gold, matched: acc.matched + s.lines!.matched, extra: acc.extra + s.lines!.extra }), {
    gold: 0,
    matched: 0,
    extra: 0,
  });

  const errors = scored.map((s) => s.payable.absError).filter((e): e is number => e !== null);

  const perFlag = Object.fromEntries(FRAUD_FLAGS.map((flag) => [flag, prf(scored.reduce((acc, s) => add(acc, s.fraud.perFlag[flag]), ZERO))]));
  const fraudMicro = prf(FRAUD_FLAGS.reduce((acc, flag) => add(acc, perFlag[flag]), ZERO));

  const timings = scored.map((s) => s.timings);
  const known = <T>(xs: (T | null)[]) => xs.filter((x): x is T => x !== null);
  const allCalls = runs.every((r) => r.calls === null) ? null : runs.flatMap((r) => r.calls ?? []);

  return {
    claims: n,
    failed: scored.filter((s) => s.status !== "ready").length,
    fields,
    fieldsMicro,
    lineItems: { claims: withLines.length, ...lineTotals, recall: ratio(lineTotals.matched, lineTotals.gold) },
    payable: {
      scored: errors.length,
      exactMatch: scored.filter((s) => s.payable.exact).length,
      exactMatchRate: ratio(scored.filter((s) => s.payable.exact).length, n),
      meanAbsError: errors.length ? errors.reduce((a, b) => a + b, 0) / errors.length : null,
      p95AbsError: percentile(errors, 95),
      maxAbsError: errors.length ? Math.max(...errors) : null,
    },
    decision: {
      correct: scored.filter((s) => s.decision.match).length,
      accuracy: ratio(scored.filter((s) => s.decision.match).length, n),
      confusion: confusionMatrix(scored.map((s) => ({ expected: s.decision.expected, predicted: s.decision.predicted }))),
    },
    fraud: {
      micro: fraudMicro,
      perFlag,
      exactClaims: scored.filter((s) => s.fraud.exact).length,
      unknownFlags: [...new Set(scored.flatMap((s) => s.fraud.unknown))],
    },
    cost: allCalls === null ? null : costSummary(allCalls, n, usdToInr),
    latencyMs: {
      source: [...new Set(timings.map((t) => t.source))],
      download: distribution(known(timings.map((t) => t.downloadMs))),
      pageExtraction: distribution(timings.flatMap((t) => t.pageExtractionMs)),
      adjudication: distribution(known(timings.map((t) => t.adjudicationMs))),
      total: distribution(known(timings.map((t) => t.totalMs))),
    },
    perClaim: scored,
  };
}

export type Aggregate = ReturnType<typeof aggregate>;

import { SLA_DAYS, slaFor } from "@/lib/sla";
import type { DecisionKind } from "@/lib/types";

// Pure calculations behind /metrics. Every number is computed together with the ids of the claims it
// counts (`members`), so a tile's click-through lists exactly those claims and nothing else.

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 5.5 * HOUR_MS;

export type MetricClaim = {
  id: string;
  externalId: string;
  plan: string | null;
  source: string;
  officerId: string | null;
  assignedToId: string | null;
  receivedAt: Date;
  intimatedAt: Date | null;
  readyAt: Date | null;
  firstOpenedAt: Date | null;
  decidedAt: Date | null;
  confirmedAt: Date | null;
  copilotDecision: DecisionKind | null;
  copilotPayablePaise: number | null;
  officerDecision: DecisionKind | null;
  officerPayablePaise: number | null;
  billedPaise: number | null;
  overrideReason: string | null;
  costUsd: number;
};

export type MetricLlmCall = { claimId: string | null; step: string; latencyMs: number; costUsd: number; ok: boolean; createdAt: Date };

export type MetricsRange = { from: Date; to: Date };

export type MetricsOptions = {
  range: MetricsRange;
  now: Date;
  usdInr: number;
  // Bank rate in percent a year; delay interest is this plus 2 (PPMC Part B para V.2(ii)).
  bankRatePercent: number;
};

export type Quantiles = { n: number; median: number | null; p90: number | null };

export type StageKey = "reading" | "waiting" | "handling" | "core";

export const STAGES: { key: StageKey; label: string; help: string }[] = [
  { key: "reading", label: "Reading pages", help: "Received to ready for review" },
  { key: "waiting", label: "Waiting for an officer", help: "Ready to first opened" },
  { key: "handling", label: "Officer handling", help: "First opened to decided" },
  { key: "core", label: "Core confirmation", help: "Decided to confirmed by the core system" },
];

export const AGEING_BUCKETS = [
  { key: "d1_3", label: "Day 1–3", min: 1, max: 3 },
  { key: "d4_7", label: "Day 4–7", min: 4, max: 7 },
  { key: "d8_11", label: "Day 8–11", min: 8, max: 11 },
  { key: "d12_15", label: "Day 12–15", min: 12, max: SLA_DAYS },
  { key: "over", label: `Over ${SLA_DAYS} days`, min: SLA_DAYS + 1, max: Number.POSITIVE_INFINITY },
] as const;

export type AgeingKey = (typeof AGEING_BUCKETS)[number]["key"];

export type StageDay = { day: string; claims: number } & Record<StageKey, number | null>;

export type OfficerRow = {
  officerId: string;
  decided: number;
  handlingMedianHours: number | null;
  overrideRate: number | null;
  plantedSeeded: number;
  plantedCaught: number;
};

export type StepLatency = { step: string; calls: number; failed: number; medianMs: number | null; p95Ms: number | null; costUsd: number };

export type Metrics = {
  range: { from: string; to: string };
  usdInr: number;
  bankRatePercent: number;
  decided: { count: number; previous: number };
  turnaroundHours: Quantiles;
  withinLimit: { share: number | null; within: number; over: number };
  handlingHours: Quantiles;
  override: { rate: number | null; count: number };
  cost: { perClaimPaise: number | null; totalPaise: number; totalUsd: number };
  ageing: { key: AgeingKey; label: string; count: number }[];
  overdueOpen: { count: number; interestPaise: number };
  stages: StageDay[];
  agreement: {
    decisionRate: number | null;
    payableExactRate: number | null;
    compared: number;
    meanDiffPaise: number | null;
    p95DiffPaise: number | null;
    meanDiffPctOfBilled: number | null;
    p95DiffPctOfBilled: number | null;
  };
  overrideReasons: { reason: string; count: number }[];
  officers: OfficerRow[];
  steps: StepLatency[];
  members: Record<string, string[]>;
};

// Drill-down keys. Anything else is rejected by the list page and API.
export const METRIC_KEYS = [
  "decided",
  "turnaround",
  "within_limit",
  "over_limit",
  "handling",
  "overridden",
  "cost",
  "decision_disagree",
  "payable_mismatch",
  "overdue_open",
  "planted",
] as const;

export function isMemberKey(key: string): boolean {
  return (
    (METRIC_KEYS as readonly string[]).includes(key) ||
    /^ageing:(d1_3|d4_7|d8_11|d12_15|over)$/.test(key) ||
    /^day:\d{4}-\d{2}-\d{2}$/.test(key) ||
    /^reason:[^\n]{1,64}$/.test(key) ||
    /^officer:[\w-]{1,64}$/.test(key) ||
    /^step:[\w.-]{1,64}$/.test(key)
  );
}

export const OVERRIDE_REASON_LABEL: Record<string, string> = {
  extraction_wrong: "Extraction wrong",
  rule_wrong: "Rule wrong",
  rule_missing: "Rule missing",
  policy_interpretation_wrong: "Policy interpretation wrong",
  fraud_signal_wrong: "Fraud signal wrong",
  other: "Other",
  not_given: "No category recorded",
};

export const reasonLabel = (reason: string) => OVERRIDE_REASON_LABEL[reason] ?? reason.replace(/_/g, " ");

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// Nearest rank: the smallest value with at least p of the values at or below it. Easy to check by hand.
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.max(0, Math.ceil(p * s.length) - 1)];
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const hours = (a: Date, b: Date) => (b.getTime() - a.getTime()) / HOUR_MS;
const quantiles = (values: number[]): Quantiles => ({ n: values.length, median: median(values), p90: percentile(values, 0.9) });

export function istDay(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

// What the officer finally decided; a decided claim without an explicit officer value accepted the copilot's.
export const finalDecision = (c: MetricClaim) => c.officerDecision ?? c.copilotDecision;
export const finalPayable = (c: MetricClaim) => c.officerPayablePaise ?? c.copilotPayablePaise;

export function isOverridden(c: MetricClaim): boolean {
  return finalDecision(c) !== c.copilotDecision || finalPayable(c) !== c.copilotPayablePaise;
}

export const isPlanted = (c: MetricClaim) => c.source === "planted";

// Simple interest at bank rate + 2% a year, from intimation (or receipt) to decision, on the amount paid.
export function delayInterestPaise(c: MetricClaim, until: Date, bankRatePercent: number): number {
  const principal = finalPayable(c) ?? 0;
  const start = c.intimatedAt ?? c.receivedAt;
  const days = Math.max(0, Math.floor((until.getTime() - start.getTime()) / DAY_MS));
  return Math.round((principal * ((bankRatePercent + 2) / 100) * days) / 365);
}

export function computeMetrics(claims: MetricClaim[], llmCalls: MetricLlmCall[], opts: MetricsOptions): Metrics {
  const { from, to } = opts.range;
  const span = to.getTime() - from.getTime();
  const prevFrom = new Date(from.getTime() - span);
  const members: Record<string, string[]> = {};
  const add = (key: string, id: string) => (members[key] ??= []).push(id);

  const inRange = (d: Date | null) => d !== null && d >= from && d < to;
  const decided = claims.filter((c) => inRange(c.decidedAt));
  const previous = claims.filter((c) => c.decidedAt && c.decidedAt >= prevFrom && c.decidedAt < from).length;

  const turnaround: number[] = [];
  const handling: number[] = [];
  let within = 0;
  let over = 0;
  let overridden = 0;
  let decisionAgree = 0;
  let payableExact = 0;
  let compared = 0;
  const diffs: number[] = [];
  const diffPcts: number[] = [];
  const reasons = new Map<string, number>();
  let totalUsd = 0;
  const byDay = new Map<string, MetricClaim[]>();
  const byOfficer = new Map<string, MetricClaim[]>();

  for (const c of decided) {
    const decidedAt = c.decidedAt as Date;
    add("decided", c.id);
    add("turnaround", c.id);
    add("cost", c.id);
    turnaround.push(hours(c.receivedAt, decidedAt));
    totalUsd += c.costUsd;

    if (slaFor(c.receivedAt, decidedAt).overBy === 0) {
      within++;
      add("within_limit", c.id);
    } else {
      over++;
      add("over_limit", c.id);
    }

    if (c.firstOpenedAt && c.firstOpenedAt <= decidedAt) {
      handling.push(hours(c.firstOpenedAt, decidedAt));
      add("handling", c.id);
    }

    if (isOverridden(c)) {
      overridden++;
      add("overridden", c.id);
      const reason = c.overrideReason ?? "not_given";
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      add(`reason:${reason}`, c.id);
    }

    if (c.copilotDecision !== null) {
      compared++;
      if (finalDecision(c) === c.copilotDecision) decisionAgree++;
      else add("decision_disagree", c.id);
      const officer = finalPayable(c);
      if (officer !== null && c.copilotPayablePaise !== null) {
        const diff = Math.abs(officer - c.copilotPayablePaise);
        if (diff === 0) payableExact++;
        else add("payable_mismatch", c.id);
        diffs.push(diff);
        if (c.billedPaise) diffPcts.push((diff / c.billedPaise) * 100);
      } else {
        add("payable_mismatch", c.id);
      }
    }

    if (isPlanted(c)) add("planted", c.id);

    const day = istDay(decidedAt);
    byDay.set(day, [...(byDay.get(day) ?? []), c]);
    add(`day:${day}`, c.id);

    const officerId = c.officerId ?? c.assignedToId;
    if (officerId) {
      byOfficer.set(officerId, [...(byOfficer.get(officerId) ?? []), c]);
      add(`officer:${officerId}`, c.id);
    }
  }

  // Open claims are every claim not yet decided, whatever the period: the clock keeps running on them.
  const ageingCounts = new Map<AgeingKey, number>(AGEING_BUCKETS.map((b) => [b.key, 0]));
  let overdueInterest = 0;
  let overdueCount = 0;
  for (const c of claims) {
    if (c.decidedAt) continue;
    const day = slaFor(c.receivedAt, opts.now).day;
    const bucket = AGEING_BUCKETS.find((b) => day >= b.min && day <= b.max);
    if (!bucket) continue;
    ageingCounts.set(bucket.key, (ageingCounts.get(bucket.key) ?? 0) + 1);
    add(`ageing:${bucket.key}`, c.id);
    if (bucket.key === "over") {
      overdueCount++;
      add("overdue_open", c.id);
      overdueInterest += delayInterestPaise(c, opts.now, opts.bankRatePercent);
    }
  }

  const stages: StageDay[] = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, list]) => {
      const avg = (pick: (c: MetricClaim) => number | null) => {
        const v = mean(list.map(pick).filter((x): x is number => x !== null));
        return v === null ? null : Math.round(v * 10) / 10;
      };
      return {
        day,
        claims: list.length,
        reading: avg((c) => (c.readyAt ? hours(c.receivedAt, c.readyAt) : null)),
        waiting: avg((c) => (c.readyAt && c.firstOpenedAt ? hours(c.readyAt, c.firstOpenedAt) : null)),
        handling: avg((c) => (c.firstOpenedAt && c.decidedAt ? hours(c.firstOpenedAt, c.decidedAt) : null)),
        core: avg((c) => (c.decidedAt && c.confirmedAt ? hours(c.decidedAt, c.confirmedAt) : null)),
      };
    });

  const officers: OfficerRow[] = [...byOfficer.entries()]
    .map(([officerId, list]) => {
      const planted = list.filter(isPlanted);
      return {
        officerId,
        decided: list.length,
        handlingMedianHours: median(list.filter((c) => c.firstOpenedAt && c.decidedAt && c.firstOpenedAt <= c.decidedAt).map((c) => hours(c.firstOpenedAt as Date, c.decidedAt as Date))),
        overrideRate: list.length ? list.filter(isOverridden).length / list.length : null,
        plantedSeeded: planted.length,
        // A planted claim carries a deliberate error, so it is caught when the officer changes the copilot's answer.
        plantedCaught: planted.filter(isOverridden).length,
      };
    })
    .sort((a, b) => b.decided - a.decided);

  // Latency per step covers model calls made in the period on the claims in scope.
  const inScope = new Set(claims.map((c) => c.id));
  const stepCalls = new Map<string, MetricLlmCall[]>();
  for (const call of llmCalls) {
    if (!inRange(call.createdAt) || !call.claimId || !inScope.has(call.claimId)) continue;
    stepCalls.set(call.step, [...(stepCalls.get(call.step) ?? []), call]);
    const key = `step:${call.step}`;
    if (!(members[key] ?? []).includes(call.claimId)) add(key, call.claimId);
  }
  const steps: StepLatency[] = [...stepCalls.entries()]
    .map(([step, calls]) => ({
      step,
      calls: calls.length,
      failed: calls.filter((c) => !c.ok).length,
      medianMs: median(calls.map((c) => c.latencyMs)),
      p95Ms: percentile(calls.map((c) => c.latencyMs), 0.95),
      costUsd: calls.reduce((s, c) => s + c.costUsd, 0),
    }))
    .sort((a, b) => a.step.localeCompare(b.step));

  const n = decided.length;
  const inrPaise = (usd: number) => Math.round(usd * opts.usdInr * 100);
  return {
    range: { from: from.toISOString(), to: to.toISOString() },
    usdInr: opts.usdInr,
    bankRatePercent: opts.bankRatePercent,
    decided: { count: n, previous },
    turnaroundHours: quantiles(turnaround),
    withinLimit: { share: n ? within / n : null, within, over },
    handlingHours: quantiles(handling),
    override: { rate: n ? overridden / n : null, count: overridden },
    cost: { perClaimPaise: n ? Math.round(inrPaise(totalUsd) / n) : null, totalPaise: inrPaise(totalUsd), totalUsd },
    ageing: AGEING_BUCKETS.map((b) => ({ key: b.key, label: b.label, count: ageingCounts.get(b.key) ?? 0 })),
    overdueOpen: { count: overdueCount, interestPaise: overdueInterest },
    stages,
    agreement: {
      decisionRate: compared ? decisionAgree / compared : null,
      payableExactRate: compared ? payableExact / compared : null,
      compared,
      meanDiffPaise: diffs.length ? Math.round(mean(diffs) as number) : null,
      p95DiffPaise: percentile(diffs, 0.95),
      meanDiffPctOfBilled: mean(diffPcts),
      p95DiffPctOfBilled: percentile(diffPcts, 0.95),
    },
    overrideReasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    officers,
    steps,
    members,
  };
}

// ---- Range parsing (India calendar days) ----

export const RANGE_PRESETS = ["today", "7d", "30d", "custom"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

export type MetricsQuery = { range: RangePreset; from?: string; to?: string; officer?: string; plan?: string };

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function istMidnight(day: string): Date {
  return new Date(`${day}T00:00:00+05:30`);
}

export function resolveRange(q: Pick<MetricsQuery, "range" | "from" | "to">, now: Date): MetricsRange {
  const today = istDay(now);
  const back = (days: number) => new Date(istMidnight(today).getTime() - days * DAY_MS);
  switch (q.range) {
    case "today":
      return { from: istMidnight(today), to: now };
    case "30d":
      return { from: back(29), to: now };
    case "custom": {
      if (q.from && ISO_DAY.test(q.from) && q.to && ISO_DAY.test(q.to) && q.from <= q.to) {
        // The "to" day is inclusive.
        return { from: istMidnight(q.from), to: new Date(Math.min(istMidnight(q.to).getTime() + DAY_MS, now.getTime())) };
      }
      return { from: back(6), to: now };
    }
    default:
      return { from: back(6), to: now };
  }
}

type RawParams = Record<string, string | string[] | undefined> | URLSearchParams;

export function parseMetricsQuery(params: RawParams): MetricsQuery {
  const get = (k: string) => {
    const v = params instanceof URLSearchParams ? params.get(k) : params[k];
    const s = Array.isArray(v) ? v[0] : v;
    return s?.trim() || undefined;
  };
  const range = get("range");
  const officer = get("officer");
  const plan = get("plan");
  return {
    range: (RANGE_PRESETS as readonly string[]).includes(range ?? "") ? (range as RangePreset) : "7d",
    from: get("from"),
    to: get("to"),
    officer: officer && /^[\w-]{1,64}$/.test(officer) ? officer : undefined,
    plan: plan && /^[A-Za-z_]{1,32}$/.test(plan) ? plan.toUpperCase() : undefined,
  };
}

export function metricsSearch(q: MetricsQuery, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  p.set("range", q.range);
  if (q.range === "custom") {
    if (q.from) p.set("from", q.from);
    if (q.to) p.set("to", q.to);
  }
  if (q.officer) p.set("officer", q.officer);
  if (q.plan) p.set("plan", q.plan);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p.toString();
}

export function memberLabel(key: string, officerName?: (id: string) => string): string {
  const fixed: Record<string, string> = {
    decided: "Decided in the period",
    turnaround: "Decided in the period (turnaround)",
    within_limit: `Decided within the ${SLA_DAYS}-day limit`,
    over_limit: `Decided after the ${SLA_DAYS}-day limit`,
    handling: "Decided after an officer opened them",
    overridden: "Officer changed the copilot's decision or amount",
    cost: "Decided in the period (cost)",
    decision_disagree: "Officer's decision differs from the copilot's",
    payable_mismatch: "Officer's payable differs from the copilot's",
    overdue_open: `Open and over the ${SLA_DAYS}-day limit`,
    planted: "Planted test claims decided",
  };
  if (fixed[key]) return fixed[key];
  const [kind, value] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (kind === "ageing") return `Open claims, ${AGEING_BUCKETS.find((b) => b.key === value)?.label ?? value}`;
  if (kind === "day") return `Decided on ${value}`;
  if (kind === "reason") return `Overrides: ${reasonLabel(value)}`;
  if (kind === "officer") return `Decided by ${officerName ? officerName(value) : value}`;
  if (kind === "step") return `Claims with ${value} model calls in the period`;
  return key;
}

// ---- One row per claim in a drill-down list ----

export type MetricClaimRow = {
  id: string;
  externalId: string;
  plan: string | null;
  officerId: string | null;
  receivedAt: string;
  decidedAt: string | null;
  turnaroundHours: number | null;
  slaDay: number;
  overBy: number;
  copilotDecision: DecisionKind | null;
  copilotPayablePaise: number | null;
  finalDecision: DecisionKind | null;
  finalPayablePaise: number | null;
  billedPaise: number | null;
  overridden: boolean;
  overrideReason: string | null;
  planted: boolean;
  costPaise: number;
};

export function toMetricRow(c: MetricClaim, now: Date, usdInr: number): MetricClaimRow {
  const until = c.decidedAt ?? now;
  const sla = slaFor(c.receivedAt, until);
  return {
    id: c.id,
    externalId: c.externalId,
    plan: c.plan,
    officerId: c.officerId ?? c.assignedToId,
    receivedAt: c.receivedAt.toISOString(),
    decidedAt: c.decidedAt?.toISOString() ?? null,
    turnaroundHours: c.decidedAt ? Math.round(hours(c.receivedAt, c.decidedAt) * 10) / 10 : null,
    slaDay: sla.day,
    overBy: sla.overBy,
    copilotDecision: c.copilotDecision,
    copilotPayablePaise: c.copilotPayablePaise,
    finalDecision: c.decidedAt ? finalDecision(c) : null,
    finalPayablePaise: c.decidedAt ? finalPayable(c) : null,
    billedPaise: c.billedPaise,
    overridden: c.decidedAt ? isOverridden(c) : false,
    overrideReason: c.overrideReason,
    planted: isPlanted(c),
    costPaise: Math.round(c.costUsd * usdInr * 100),
  };
}

export function memberRows(result: { metrics: Metrics; claims: MetricClaim[] }, key: string, now: Date): MetricClaimRow[] {
  const ids = new Set(result.metrics.members[key] ?? []);
  return result.claims.filter((c) => ids.has(c.id)).map((c) => toMetricRow(c, now, result.metrics.usdInr));
}

// ---- Display ----

export function formatHours(h: number | null): string {
  if (h === null) return "–";
  if (h < 1) return `${Math.round(h * 60)} min`;
  const value = h < 10 ? h.toFixed(1) : Math.round(h).toString();
  return h >= 48 ? `${value} h (${(h / 24).toFixed(1)} days)` : `${value} h`;
}

export const formatShare = (share: number | null) => (share === null ? "–" : `${Math.round(share * 100)}%`);

export const formatMs = (ms: number | null) => (ms === null ? "–" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

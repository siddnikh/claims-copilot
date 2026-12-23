import { describe, expect, test } from "bun:test";
import { computeMetrics, isMemberKey, median, parseMetricsQuery, percentile, resolveRange, type MetricClaim, type MetricLlmCall } from "./metrics";

const t = (s: string) => new Date(`${s}+05:30`);

const base: Omit<MetricClaim, "id" | "externalId" | "receivedAt"> = {
  plan: "SENIOR",
  source: "upload",
  officerId: null,
  assignedToId: null,
  intimatedAt: null,
  readyAt: null,
  firstOpenedAt: null,
  decidedAt: null,
  confirmedAt: null,
  copilotDecision: null,
  copilotPayablePaise: null,
  officerDecision: null,
  officerPayablePaise: null,
  billedPaise: null,
  overrideReason: null,
  costUsd: 0,
};

// Five claims, worked by hand below. Period: 14 Dec 00:00 to 21 Dec 00:00 IST; now is 20 Dec 12:00 IST.
const claims: MetricClaim[] = [
  {
    ...base,
    id: "c1",
    externalId: "C1",
    officerId: "u1",
    receivedAt: t("2026-12-14T10:00:00"),
    readyAt: t("2026-12-14T11:00:00"),
    firstOpenedAt: t("2026-12-14T13:00:00"),
    decidedAt: t("2026-12-15T10:00:00"),
    confirmedAt: t("2026-12-15T12:00:00"),
    copilotDecision: "approve",
    copilotPayablePaise: 5_000_000,
    officerDecision: "approve",
    officerPayablePaise: 5_000_000,
    billedPaise: 5_000_000,
    costUsd: 0.1,
  },
  {
    ...base,
    id: "c2",
    externalId: "C2",
    officerId: "u1",
    receivedAt: t("2026-12-01T09:00:00"),
    readyAt: t("2026-12-01T10:00:00"),
    firstOpenedAt: t("2026-12-15T09:00:00"),
    decidedAt: t("2026-12-16T09:00:00"),
    copilotDecision: "partial",
    copilotPayablePaise: 2_000_000,
    officerDecision: "partial",
    officerPayablePaise: 1_500_000,
    billedPaise: 3_000_000,
    overrideReason: "rule_wrong",
    costUsd: 0.2,
  },
  {
    ...base,
    id: "c3",
    externalId: "C3",
    source: "planted",
    officerId: "u2",
    receivedAt: t("2026-12-15T08:00:00"),
    readyAt: t("2026-12-15T09:00:00"),
    decidedAt: t("2026-12-15T14:00:00"),
    copilotDecision: "query",
    copilotPayablePaise: 1_000_000,
    officerDecision: "reject",
    officerPayablePaise: 0,
    billedPaise: 1_000_000,
    costUsd: 0.3,
  },
  {
    ...base,
    id: "c4",
    externalId: "C4",
    officerId: "u1",
    receivedAt: t("2026-12-08T10:00:00"),
    decidedAt: t("2026-12-10T10:00:00"),
    copilotDecision: "approve",
    copilotPayablePaise: 100_000,
    costUsd: 1,
  },
  {
    ...base,
    id: "c5",
    externalId: "C5",
    assignedToId: "u1",
    intimatedAt: t("2026-11-29T12:00:00"),
    receivedAt: t("2026-11-30T12:00:00"),
    copilotDecision: "approve",
    copilotPayablePaise: 400_000,
  },
];

const call = (claimId: string, latencyMs: number, createdAt: string, ok = true): MetricLlmCall => ({ claimId, step: "page_read", latencyMs, costUsd: 0.01, ok, createdAt: t(createdAt) });
const calls: MetricLlmCall[] = [
  call("c1", 1000, "2026-12-14T10:30:00"),
  call("c2", 3000, "2026-12-14T10:30:00"),
  call("c3", 2000, "2026-12-15T08:30:00"),
  call("c3", 5000, "2026-12-15T08:31:00", false),
  call("c4", 9000, "2026-12-08T10:30:00"), // before the period
  call("other-claim", 9000, "2026-12-15T08:30:00"), // not in scope
];

const range = { from: t("2026-12-14T00:00:00"), to: t("2026-12-21T00:00:00") };
const m = computeMetrics(claims, calls, { range, now: t("2026-12-20T12:00:00"), usdInr: 85, bankRatePercent: 5.5 });

describe("computeMetrics on five hand-worked claims", () => {
  test("decided count and previous period", () => {
    // C1, C2, C3 decided in the period; C4 on 10 Dec falls in the previous 7 days (7 to 14 Dec).
    expect(m.decided).toEqual({ count: 3, previous: 1 });
    expect(m.members.decided).toEqual(["c1", "c2", "c3"]);
  });

  test("turnaround received to decided", () => {
    // C1 24 h, C2 15 days = 360 h, C3 6 h. Median 24; p90 nearest rank ceil(2.7) = 3rd = 360.
    expect(m.turnaroundHours).toEqual({ n: 3, median: 24, p90: 360 });
  });

  test("15-day limit", () => {
    // C2: received 1 Dec 09:00, decided 16 Dec 09:00 is day 16, one over. C1 is day 2, C3 day 1.
    expect(m.withinLimit).toEqual({ share: 2 / 3, within: 2, over: 1 });
    expect(m.members.over_limit).toEqual(["c2"]);
    expect(m.members.within_limit).toEqual(["c1", "c3"]);
  });

  test("officer handling time", () => {
    // C1 13:00 to 10:00 next day = 21 h; C2 24 h; C3 was never opened. Median 22.5.
    expect(m.handlingHours).toEqual({ n: 2, median: 22.5, p90: 24 });
    expect(m.members.handling).toEqual(["c1", "c2"]);
  });

  test("override rate and reasons", () => {
    // C2 changed the amount, C3 changed the decision.
    expect(m.override).toEqual({ rate: 2 / 3, count: 2 });
    expect(m.members.overridden).toEqual(["c2", "c3"]);
    expect(m.overrideReasons).toEqual([
      { reason: "rule_wrong", count: 1 },
      { reason: "not_given", count: 1 },
    ]);
    expect(m.members["reason:rule_wrong"]).toEqual(["c2"]);
  });

  test("cost per claim in rupees", () => {
    // $0.10 + $0.20 + $0.30 = $0.60 x 85 = ₹51 = 5,100 paise; per claim 1,700 paise.
    expect(m.cost.totalPaise).toBe(5_100);
    expect(m.cost.perClaimPaise).toBe(1_700);
  });

  test("ageing and interest on open claims", () => {
    // C5 received 30 Nov 12:00; on 20 Dec 12:00 that is day 21, over the limit.
    expect(m.ageing.map((a) => a.count)).toEqual([0, 0, 0, 0, 1]);
    expect(m.members["ageing:over"]).toEqual(["c5"]);
    // ₹4,000 x 7.5% x 21 days (from intimation on 29 Nov) / 365 = 1,726 paise.
    expect(m.overdueOpen).toEqual({ count: 1, interestPaise: 1_726 });
  });

  test("copilot vs officer", () => {
    // Decisions agree on C1 and C2; payables match on C1 only. Differences 0, ₹5,000, ₹10,000.
    expect(m.agreement.compared).toBe(3);
    expect(m.agreement.decisionRate).toBe(2 / 3);
    expect(m.agreement.payableExactRate).toBe(1 / 3);
    expect(m.agreement.meanDiffPaise).toBe(500_000);
    expect(m.agreement.p95DiffPaise).toBe(1_000_000);
    expect(m.agreement.meanDiffPctOfBilled).toBeCloseTo((0 + 50 / 3 + 100) / 3, 6);
    expect(m.agreement.p95DiffPctOfBilled).toBe(100);
    expect(m.members.decision_disagree).toEqual(["c3"]);
    expect(m.members.payable_mismatch).toEqual(["c2", "c3"]);
  });

  test("time per stage per decision day", () => {
    expect(m.stages).toEqual([
      { day: "2026-12-15", claims: 2, reading: 1, waiting: 2, handling: 21, core: 2 },
      { day: "2026-12-16", claims: 1, reading: 1, waiting: 335, handling: 24, core: null },
    ]);
    expect(m.members["day:2026-12-15"]).toEqual(["c1", "c3"]);
  });

  test("per officer, with planted claims", () => {
    expect(m.officers).toEqual([
      { officerId: "u1", decided: 2, handlingMedianHours: 22.5, overrideRate: 0.5, plantedSeeded: 0, plantedCaught: 0 },
      { officerId: "u2", decided: 1, handlingMedianHours: null, overrideRate: 1, plantedSeeded: 1, plantedCaught: 1 },
    ]);
    expect(m.members.planted).toEqual(["c3"]);
  });

  test("latency per step counts only in-period calls on claims in scope", () => {
    expect(m.steps).toEqual([{ step: "page_read", calls: 4, failed: 1, medianMs: 2500, p95Ms: 5000, costUsd: expect.closeTo(0.04, 9) }]);
    expect(m.members["step:page_read"]).toEqual(["c1", "c2", "c3"]);
  });

  test("every tile's click-through lists exactly the claims it counts", () => {
    const len = (k: string) => m.members[k]?.length ?? 0;
    expect(len("decided")).toBe(m.decided.count);
    expect(len("turnaround")).toBe(m.turnaroundHours.n);
    expect(len("within_limit")).toBe(m.withinLimit.within);
    expect(len("over_limit")).toBe(m.withinLimit.over);
    expect(len("handling")).toBe(m.handlingHours.n);
    expect(len("overridden")).toBe(m.override.count);
    expect(len("cost")).toBe(m.decided.count);
    expect(len("overdue_open")).toBe(m.overdueOpen.count);
    for (const a of m.ageing) expect(len(`ageing:${a.key}`)).toBe(a.count);
    for (const r of m.overrideReasons) expect(len(`reason:${r.reason}`)).toBe(r.count);
    for (const d of m.stages) expect(len(`day:${d.day}`)).toBe(d.claims);
    for (const o of m.officers) expect(len(`officer:${o.officerId}`)).toBe(o.decided);
    expect(len("decision_disagree")).toBe(m.agreement.compared - Math.round((m.agreement.decisionRate ?? 0) * m.agreement.compared));
  });
});

describe("helpers", () => {
  test("median and nearest-rank percentile", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(percentile([10, 20, 30, 40], 0.5)).toBe(20);
    expect(percentile([10, 20, 30, 40], 0.95)).toBe(40);
  });

  test("ranges are India calendar days", () => {
    const now = t("2026-12-20T09:30:00");
    expect(resolveRange({ range: "today" }, now).from.toISOString()).toBe("2026-12-19T18:30:00.000Z");
    expect(resolveRange({ range: "7d" }, now).from.toISOString()).toBe("2026-12-13T18:30:00.000Z");
    const custom = resolveRange({ range: "custom", from: "2026-12-01", to: "2026-12-02" }, now);
    expect([custom.from.toISOString(), custom.to.toISOString()]).toEqual(["2026-11-30T18:30:00.000Z", "2026-12-02T18:30:00.000Z"]);
  });

  test("query parsing rejects odd values", () => {
    expect(parseMetricsQuery({ range: "1y", officer: "x'; drop", plan: "senior" })).toEqual({ range: "7d", from: undefined, to: undefined, officer: undefined, plan: "SENIOR" });
    expect(isMemberKey("ageing:over")).toBe(true);
    expect(isMemberKey("ageing:nope")).toBe(false);
    expect(isMemberKey("officer:abc123")).toBe(true);
    expect(isMemberKey("__proto__")).toBe(false);
    expect(isMemberKey("reason:Extraction wrong")).toBe(true);
  });
});

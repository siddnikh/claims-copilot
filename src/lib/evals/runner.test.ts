import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCases } from "./cases";
import { aggregate } from "./metrics";
import { runOffline } from "./offline";
import { buildReport, gateFailures, renderMarkdown } from "./report";

const meta = {
  mode: "fake" as const,
  startedAt: "2026-12-23T00:00:00.000Z",
  finishedAt: "2026-12-23T00:00:01.000Z",
  git: { commit: null, dirty: null },
  rulesetVersion: "test",
  engineVersion: "test",
  extraction: null,
  target: null,
  usdToInr: 85,
  argv: [],
};

describe("case loading", () => {
  test("gold set plus evals/cases, with the fraud overlay applied", () => {
    const { cases, gold, caseFiles } = loadCases();
    expect(gold.cases).toBe(20);
    expect(caseFiles.map((f) => f.path)).toContain("evals/cases/example-duplicate-bill.json");
    const clm008 = cases.find((c) => c.claim_id === "CLM008")!;
    expect(clm008.expected.fraud_flags).toEqual(["total_mismatch"]);
    expect(clm008.annotation_path).toBe("data/gold/annotations/CLM008.json");
    expect(clm008.policy_number).toMatch(/^STH/);
    expect(clm008.files.every((f) => f.startsWith("CLM008/"))).toBe(true);
    const example = cases.find((c) => c.claim_id === "EX-DUP-001")!;
    expect(example.files.every((f) => f.startsWith("CLM002/"))).toBe(true);
    expect(example.expected.line_amounts?.length).toBeGreaterThan(0);
  });

  test("rejects malformed and duplicate cases with the file name", () => {
    const root = mkdtempSync(join(tmpdir(), "evalcases-"));
    mkdirSync(join(root, "data/gold"), { recursive: true });
    mkdirSync(join(root, "evals/cases"), { recursive: true });
    const row = { claim_id: "X1", decision: "approve", payable_amount: 1, patient_name: "A", admission_date: "2026-01-01", discharge_date: "2026-01-02", diagnosis: "D", total_billed: 1 };
    writeFileSync(join(root, "data/gold/gold_set_20.json"), JSON.stringify([row]));
    writeFileSync(join(root, "evals/cases/_template.json"), "not json, skipped because of the underscore");
    writeFileSync(join(root, "evals/cases/bad.json"), JSON.stringify([{ ...row, claim_id: "X2", decision: "maybe" }]));
    expect(() => loadCases({ root })).toThrow(/bad\.json/);
    writeFileSync(join(root, "evals/cases/bad.json"), JSON.stringify([row]));
    expect(() => loadCases({ root })).toThrow(/X1 appears twice/);
  });
});

describe("fake run over the gold set", () => {
  test("reproduces every gold decision, payable and fraud flag", async () => {
    const { cases, gold, caseFiles } = loadCases();
    const runs = await runOffline(cases, { mode: "fake" });
    const report = buildReport({ ...meta, gold, caseFiles }, aggregate(cases, runs));
    expect(gateFailures(report)).toEqual([]);
    expect(report.metrics.decision.accuracy).toBe(1);
    expect(report.metrics.lineItems.recall).toBe(1);
    expect(report.metrics.cost?.usd).toBe(0);
    // Known gold caveat: CLM016's gold discharge date is the untampered one, which no document shows.
    const misses = report.perClaim.flatMap((c) => Object.entries(c.fields).filter(([, f]) => !f.match).map(([name]) => `${c.claim_id}.${name}`));
    expect(misses).toEqual(["CLM016.discharge_date"]);
    expect(renderMarkdown(report)).toContain("| Decision accuracy | 100.0% (21/21) |");
  });

  test("a duplicate-bill case is only flagged when the claim it copies ran first", async () => {
    const { cases } = loadCases();
    const example = cases.filter((c) => c.claim_id === "EX-DUP-001");
    const [alone] = await runOffline(example, { mode: "fake" });
    expect(alone.prediction.fraud_flags).toEqual([]);
  });
});

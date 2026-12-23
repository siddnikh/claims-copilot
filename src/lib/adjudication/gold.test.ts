import { describe, expect, test } from "bun:test";
import { detectFraud } from "@/lib/fraud";
import { adjudicate } from "./index";
import { goldFacts, loadGold } from "./fixtures";

const NOW = new Date("2026-12-22T00:00:00Z");
const gold = loadGold();

describe("gold set CLM001-CLM020", () => {
  test("has 20 rows", () => expect(gold.length).toBe(20));

  for (const row of gold) {
    test(`${row.claim_id}: ${row.decision} ₹${row.payable_amount}`, async () => {
      const facts = goldFacts(row.claim_id);
      const fraud = await detectFraud(facts, { now: NOW, findPriorBills: async () => [] });
      const result = await adjudicate(facts, fraud);

      expect(result.payablePaise).toBe(row.payable_amount * 100);
      expect(result.billedPaise).toBe(row.total_billed * 100);
      expect(result.decision).toBe(row.decision as typeof result.decision);
      // The 1.3 sum insured cap must never be what decides a gold payable.
      expect(row.payable_amount * 100).toBeLessThan(facts.member!.sumInsuredPaise);
      expect((result.queryReasons ?? []).length > 0).toBe(row.decision === "query");
      const cited = result.citations.map((c) => c.clause);
      for (const clause of row.policy_clauses) expect(cited).toContain(clause);

      const high = fraud.filter((f) => f.severity === "high").map((f) => f.type);
      if (row.claim_id === "CLM008") expect(new Set(high)).toEqual(new Set(["total_mismatch"]));
      else if (row.claim_id === "CLM016") expect(new Set(high)).toEqual(new Set(["impossible_dates"]));
      else expect(high).toEqual([]);

      const flags = new Set(fraud.map((f) => f.type));
      if (row.claim_id === "CLM007" || row.claim_id === "CLM019") expect(flags).toEqual(new Set(["duplicate_bill"]));
      else if (row.claim_id !== "CLM008" && row.claim_id !== "CLM016") expect(flags.size).toBe(0);

      // Every line carries a payable, a reason and clause ids; lines reconcile with the steps.
      for (const line of result.lines) {
        expect(line.reason.length).toBeGreaterThan(0);
        expect(line.clauses.length).toBeGreaterThan(0);
      }
      expect(result.lines.reduce((s, l) => s + l.billedPaise, 0)).toBe(result.billedPaise);
      const last = result.steps.at(-1);
      expect(last ? last.runningPaise : result.billedPaise).toBe(result.payablePaise);
      if (row.decision === "query") expect(result.reasons[0]).toBe(row.reason.split("; ")[0]);
    });
  }
});

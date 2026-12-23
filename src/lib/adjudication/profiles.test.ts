import { describe, expect, test } from "bun:test";
import { detectFraud } from "@/lib/fraud";
import type { ClaimFacts } from "@/lib/types";
import { adjudicateFacts, unadjudicable } from "./engine";
import { adjudicate } from "./index";
import { buildFacts, goldFacts, loadGold, type SyntheticClaim } from "./fixtures";
import { FAMILY, GOLD_PROFILE, IRDAI_STRICT_PROFILE, RULESET_VERSION, rulesetForPlan, SMART, withProfile, type RuleProfile, type Ruleset } from "./policies";

const STRICT_SMART = withProfile(SMART, IRDAI_STRICT_PROFILE);
// Strict settings, but with a known-balance assumption, to test one flag at a time.
const STRICT_NO_BALANCE_QUERY: RuleProfile = { ...IRDAI_STRICT_PROFILE, sumInsured: { cap: true, unknownBalance: "assume_sum_insured" } };

const run = (c: SyntheticClaim, ruleset: Ruleset) => adjudicateFacts(buildFacts(c), [], ruleset);
const withBalance = (facts: ClaimFacts, rupees: number | null): ClaimFacts => ({ ...facts, member: { ...facts.member!, availableSumInsuredPaise: rupees === null ? null : rupees * 100 } });
const room = { description: "Room rent", category: "room_rent" as const, qty: 2, rate: 5_000, amount: 10_000 };

describe("rule profiles", () => {
  test("the gold profile is the default and keeps the plain ruleset version", () => {
    expect(rulesetForPlan("SMART")!.profile).toBe(GOLD_PROFILE);
    expect(rulesetForPlan("SMART")!.version).toBe(`SMART@${RULESET_VERSION}`);
    expect(rulesetForPlan("smart", IRDAI_STRICT_PROFILE)!.version).toBe(`SMART@${RULESET_VERSION}+irdai-strict`);
    expect(withProfile(STRICT_SMART, GOLD_PROFILE).version).toBe(SMART.version);
  });

  test("the strict profile changes no gold payable or decision except through the unknown balance", async () => {
    for (const row of loadGold()) {
      const facts = goldFacts(row.claim_id);
      const fraud = await detectFraud(facts, { now: new Date("2026-12-22T00:00:00Z"), findPriorBills: async () => [] });
      const strict = await adjudicate(facts, fraud, STRICT_NO_BALANCE_QUERY);
      expect([row.claim_id, strict.payablePaise, strict.decision]).toEqual([row.claim_id, row.payable_amount * 100, row.decision]);
      const withQuery = await adjudicate(facts, fraud, IRDAI_STRICT_PROFILE);
      expect(withQuery.payablePaise).toBe(row.payable_amount * 100);
      expect(withQuery.decision).toBe("query");
    }
  });
});

describe("unlisted model-labelled non-payables (F4.1)", () => {
  const claim: SyntheticClaim = { lines: [room, { description: "Misc service fee", category: "non_payable", amount: 100 }] };

  test("gold: removed and marked for the officer", () => {
    const r = run(claim, SMART);
    expect(r.lines[1]).toMatchObject({ payablePaise: 0, decidedBy: "extraction_category" });
    expect(r.notices).toEqual([]);
  });

  test("strict: paid in full with a low-severity check notice, not a query", () => {
    const r = run(claim, withProfile(SMART, STRICT_NO_BALANCE_QUERY));
    expect(r.lines[1]).toMatchObject({ payablePaise: 10_000, clauses: ["2.1", "5.1"] });
    expect(r.lines[1].reason).toContain("officer to check");
    expect(r.notices.map((n) => [n.type, n.severity])).toEqual([["possible_non_payable", "low"]]);
    expect(r.payablePaise).toBe(r.billedPaise);
    expect(r.decision).toBe("approve");
    expect(r.queryReasons).toEqual([]);
  });

  test("strict: a listed item is still removed", () => {
    const r = run({ lines: [room, { description: "Toiletries", category: "non_payable", amount: 300 }] }, withProfile(SMART, STRICT_NO_BALANCE_QUERY));
    expect(r.lines[1].payablePaise).toBe(0);
    expect(r.notices).toEqual([]);
  });

  test("strict: a verified 'payable' clause answer no longer holds the line or queries", () => {
    const facts = buildFacts(claim);
    const r = adjudicateFacts(facts, [], withProfile(SMART, STRICT_NO_BALANCE_QUERY), {
      lineInterpretations: new Map([[2, { clauseId: "2.1", citation: "room rent, nursing", verdict: "payable", confidence: 0.9, rationale: "" }]]),
    });
    expect(r.lines[1].payablePaise).toBe(10_000);
    expect(r.decision).toBe("approve");
  });
});

describe("item-level non-payable exceptions (F4.2)", () => {
  const gloves = (description: string): SyntheticClaim => ({ lines: [room, { description, category: "consumable", amount: 400 }] });

  test("gold: every gloves line is non-payable", () => {
    expect(run(gloves("Sterile surgical gloves"), SMART).lines[1].payablePaise).toBe(0);
  });

  test("strict: sterile and surgical gloves are paid; plain, unsterile and non-sterile gloves are not", () => {
    const strict = withProfile(SMART, STRICT_NO_BALANCE_QUERY);
    const paid = run(gloves("Sterile surgical gloves"), strict).lines[1];
    expect(paid).toMatchObject({ payablePaise: 40_000, decidedBy: "keyword_rule", clauses: ["2.1", "5.1"] });
    expect(paid.reason).toContain("sterilised gloves are payable");
    expect(run(gloves("Surgical gloves 7.5"), strict).lines[1].payablePaise).toBe(40_000);
    for (const d of ["Gloves", "Examination gloves (unsterile)", "Non-sterile gloves", "Nonsterile gloves"]) {
      expect([d, run(gloves(d), strict).lines[1].payablePaise]).toEqual([d, 0]);
    }
  });
});

describe("proportionate deduction on ICU (F4.3)", () => {
  // Family ICU limit 12,000/day; charged 15,000/day for 2 days.
  const icuClaim: SyntheticClaim = {
    plan: "FAMILY",
    roomType: "ICU",
    lines: [
      { description: "ICU charges", category: "icu", qty: 2, rate: 15_000, amount: 30_000 },
      { description: "Nursing charges", category: "nursing", amount: 2_000 },
      { description: "Pharmacy", category: "pharmacy", amount: 5_000 },
    ],
  };

  test("gold: a capped ICU room pro-rates nursing at limit/charged", () => {
    const r = run(icuClaim, FAMILY);
    expect(r.lines.map((l) => l.payablePaise)).toEqual([2_400_000, 160_000, 500_000]);
    expect(r.decision).toBe("partial");
  });

  test("strict: the ICU room is still capped, but nursing is paid in full", () => {
    const r = run(icuClaim, withProfile(FAMILY, STRICT_NO_BALANCE_QUERY));
    expect(r.lines.map((l) => l.payablePaise)).toEqual([2_400_000, 200_000, 500_000]);
    expect(r.lines[1].reason).toContain("does not apply proportionate deduction");
    expect(r.steps.map((s) => s.clauses[0])).toEqual(["4.1"]);
    expect(r.decision).toBe("partial");
  });

  test("strict: a capped normal room still pro-rates", () => {
    const r = run({ plan: "FAMILY", lines: [{ description: "Room rent", category: "room_rent", qty: 2, rate: 9_000, amount: 18_000 }, { description: "Nursing charges", category: "nursing", amount: 3_000 }] }, withProfile(FAMILY, STRICT_NO_BALANCE_QUERY));
    expect(r.lines[1].payablePaise).toBe(200_000);
  });
});

describe("sum insured cap (F6, clause 1.3)", () => {
  // Family Floater with a 50,000 sum insured and 80,000 of payable lines.
  const big: SyntheticClaim = { plan: "FAMILY", sumInsured: 50_000, lines: [room, { description: "Implants", category: "implant", amount: 70_000 }] };

  test("gold: payable is capped at the sum insured, last, and the claim is partial", () => {
    const r = run(big, FAMILY);
    expect(r.payablePaise).toBe(5_000_000);
    expect(r.steps.at(-1)).toMatchObject({ deltaPaise: -3_000_000, runningPaise: 5_000_000, clauses: ["1.3"] });
    expect(r.reasons).toEqual(["Capped at the sum insured INR 50,000 (clause 1.3)"]);
    expect(r.citations.map((c) => c.clause)).toContain("1.3");
    expect(r.decision).toBe("partial");
  });

  test("a known balance caps below the sum insured", () => {
    const r = adjudicateFacts(withBalance(buildFacts(big), 20_000), [], FAMILY);
    expect(r.payablePaise).toBe(2_000_000);
    expect(r.reasons[0]).toContain("still available INR 20,000");
  });

  test("gold: an unknown balance does not query", () => {
    expect(run({ lines: [room] }, SMART).decision).toBe("approve");
  });

  test("a missing sum insured queries as a system problem and keeps the payable as a suggestion", () => {
    const noSi = (c: SyntheticClaim, ruleset: Ruleset) => adjudicateFacts({ ...buildFacts(c), member: { ...buildFacts(c).member!, sumInsuredPaise: 0 } }, [], ruleset);
    // Family limits are fixed amounts, so the room cap still applies; the 1.3 cap is skipped.
    const family = noSi({ plan: "FAMILY", lines: [{ description: "Room rent", category: "room_rent", qty: 2, rate: 9_000, amount: 18_000 }, { description: "Implants", category: "implant", amount: 70_000 }] }, FAMILY);
    expect(family.decision).toBe("query");
    expect(family.payablePaise).toBe(8_200_000);
    expect(family.queryReasons).toEqual([{ category: "system", message: "Sum insured not available from the core system" }]);
    expect(family.reasons[0]).toBe("Sum insured not available from the core system");
    // Smart limits are a share of the sum insured: never computed from 0, the room is paid in full for the officer to confirm.
    const smart = noSi({ lines: [{ description: "Room rent", category: "room_rent", qty: 2, rate: 9_000, amount: 18_000 }, { description: "Nursing charges", category: "nursing", amount: 2_000 }] }, SMART);
    expect(smart.decision).toBe("query");
    expect(smart.payablePaise).toBe(2_000_000);
    expect(smart.lines[0].reason).toContain("sum insured not available");
    expect(smart.steps).toEqual([]);
    expect(smart.queryReasons.map((q) => q.category)).toEqual(["system"]);
  });

  test("strict: an unknown balance sends the claim to query as internal review; the payable is still computed", () => {
    const r = run({ lines: [room] }, STRICT_SMART);
    expect(r.decision).toBe("query");
    expect(r.payablePaise).toBe(1_000_000);
    expect(r.queryReasons).toEqual([{ category: "internal_review", message: expect.stringContaining("Sum insured still available") }]);
    const known = adjudicateFacts(withBalance(buildFacts({ lines: [room] }), 100_000), [], STRICT_SMART);
    expect(known.decision).toBe("approve");
  });
});

describe("query reason categories (F8)", () => {
  test("a claim that is not on query has no query reasons", async () => {
    const r = run({ lines: [room] }, SMART);
    expect(r.queryReasons).toEqual([]);
  });

  test("gold CLM008 and CLM016: consistency signals are internal review, and the decision is unchanged", async () => {
    for (const id of ["CLM008", "CLM016"]) {
      const facts = goldFacts(id);
      const fraud = await detectFraud(facts, { now: new Date("2026-12-22T00:00:00Z"), findPriorBills: async () => [] });
      const r = await adjudicate(facts, fraud);
      expect(r.decision).toBe("query");
      expect(r.queryReasons!.length).toBeGreaterThan(0);
      expect(r.queryReasons!.every((q) => q.category === "internal_review")).toBe(true);
      expect(r.queryReasons!.map((q) => q.message)).toEqual(r.reasons.slice(0, r.queryReasons!.length));
    }
  });

  test("missing admission date and missing bill lines are document deficiencies", () => {
    expect(run({ admission: null, lines: [room] }, SMART).queryReasons).toEqual([{ category: "document_deficiency", message: expect.stringContaining("Admission date not found") }]);
    expect(run({ lines: [] }, SMART).queryReasons).toEqual([{ category: "document_deficiency", message: "No bill line items found" }]);
  });

  test("core faults, missing member records, unknown plans and claim types are system problems", async () => {
    const facts = buildFacts({ lines: [room] });
    expect(unadjudicable(facts, "Core system could not return the policy (POLICY_NOT_FOUND)").queryReasons[0].category).toBe("system");
    expect((await adjudicate({ ...facts, member: null }, [])).queryReasons![0].category).toBe("system");
    expect((await adjudicate({ ...facts, member: { ...facts.member!, plan: "GOLD" } }, [])).queryReasons![0].category).toBe("system");
    expect(run({ claimType: "maternity", lines: [room] }, SMART).queryReasons[0].category).toBe("system");
  });

  test("extraction trust signals and unverified clause answers are internal review", () => {
    const r = run({ billConfidence: 0.5, lines: [room] }, SMART);
    expect(r.queryReasons.map((q) => q.category)).toEqual(["internal_review"]);
    const bad = adjudicateFacts(buildFacts({ lines: [room, { description: "Sanitiser", category: "other", amount: 100 }] }), [], SMART, {
      lineInterpretations: new Map([[2, { clauseId: "5.1", citation: "not in the clause", verdict: "non_payable", confidence: 0.9, rationale: "" }]]),
    });
    expect(bad.queryReasons.map((q) => q.category)).toEqual(["internal_review"]);
  });
});

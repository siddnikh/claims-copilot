import { describe, expect, test } from "bun:test";
import { buildFacts, GOLD_CLAIM_IDS, goldFacts } from "@/lib/adjudication/fixtures";
import { checkCrossClaimDuplicates, checkImpossibleDates, checkNameAgeMismatch, checkTotalMismatch, namesCompatible, namesReadingVariant, runClaimChecks, type PriorBill } from "./checks";
import { detectFraud } from "./index";

const NOW = new Date("2026-12-22T00:00:00Z");
const room = (days: number) => ({ description: "Room rent", category: "room_rent" as const, qty: days, rate: 5_000, amount: 5_000 * days });

describe("gold claims: no false alarms", () => {
  for (const id of GOLD_CLAIM_IDS) {
    test(id, () => {
      const signals = runClaimChecks(goldFacts(id), { now: NOW });
      const summary = signals.map((s) => `${s.type}:${s.severity}`).sort();
      const expected: Record<string, string[]> = {
        CLM007: ["duplicate_bill:low"],
        CLM008: ["total_mismatch:high"],
        CLM016: ["impossible_dates:high", "impossible_dates:high"],
        CLM019: ["duplicate_bill:low"],
      };
      expect(summary).toEqual(expected[id] ?? []);
    });
  }

  test("CLM016 reports discharge before admission with page evidence", () => {
    const [first] = checkImpossibleDates(goldFacts("CLM016"), { now: NOW });
    expect(first.message).toBe("Discharge date before admission date on documents (clause 7.4)");
    expect((first.evidence.pages as unknown[]).length).toBeGreaterThan(1);
  });

  test("CLM008 reports the 40,000 inflation", () => {
    const [s] = checkTotalMismatch(goldFacts("CLM008"));
    expect(s.evidence).toMatchObject({ printedTotalPaise: 9_725_000, lineSumPaise: 5_725_000, differencePaise: 4_000_000 });
  });
});

describe("impossible_dates", () => {
  test("admission in the future", () => {
    const s = checkImpossibleDates(buildFacts({ admission: "2027-01-05", discharge: "2027-01-07", lines: [room(2)] }), { now: NOW });
    expect(s.map((x) => x.evidence.check)).toContain("date_in_future");
  });

  test("bill dated before admission", () => {
    const s = checkImpossibleDates(buildFacts({ billDate: "2026-09-25", lines: [room(2)] }), { now: NOW });
    expect(s.map((x) => x.evidence.check)).toEqual(["bill_before_admission"]);
  });

  test("room-rent days inconsistent with the stay", () => {
    const s = checkImpossibleDates(buildFacts({ admission: "2026-10-01", discharge: "2026-10-03", lines: [room(5)] }), { now: NOW });
    expect(s.map((x) => x.evidence.check)).toEqual(["stay_days_mismatch"]);
    expect(checkImpossibleDates(buildFacts({ admission: "2026-10-01", discharge: "2026-10-01", lines: [room(1)] }), { now: NOW })).toEqual([]);
  });
});

describe("total_mismatch", () => {
  test("tolerates ₹1, flags more", () => {
    const lines = [room(2), { description: "Pharmacy", category: "pharmacy" as const, amount: 1_000 }];
    expect(checkTotalMismatch(buildFacts({ printedTotal: 11_001, lines }))).toEqual([]);
    expect(checkTotalMismatch(buildFacts({ printedTotal: 11_002, lines })).length).toBe(1);
  });
});

describe("name_age_mismatch", () => {
  test("tolerates case, honorifics, initials and word order", () => {
    expect(namesCompatible("Smt. G. Menon", "Geeta Menon")).toBe(true);
    expect(namesCompatible("MR ARVIND RAO", "Arvind Rao")).toBe(true);
    expect(namesCompatible("Menon Geeta", "Geeta Menon")).toBe(true);
    expect(namesCompatible("Geeta K Menon", "Geeta Menon")).toBe(true);
    expect(namesCompatible("Geeta Pillai", "Geeta Menon")).toBe(false);
    expect(namesCompatible("G. M.", "Geeta Menon")).toBe(false);
  });

  const withIdentities = (identities: { name: string | null; age: number | null; gender: string | null }[]) => {
    const f = buildFacts({ dob: "1974-03-09", age: 52, admission: "2026-11-21", discharge: "2026-11-23", lines: [room(2)] });
    return { ...f, member: { ...f.member!, memberName: "Geeta Menon" }, identities: identities.map((i, n) => ({ pageId: `p${n}`, docType: "bill" as const, ...i })) };
  };

  test("age off by one is tolerated; off by more is flagged", () => {
    expect(checkNameAgeMismatch(withIdentities([{ name: "Geeta Menon", age: 52, gender: "F" }, { name: "Mrs Geeta Menon", age: 51, gender: "Female" }]))).toEqual([]);
    const s = checkNameAgeMismatch(withIdentities([{ name: "Geeta Menon", age: 58, gender: "F" }]));
    expect(s.map((x) => x.evidence.check)).toEqual(["age"]);
  });

  test("different person or gender is flagged", () => {
    expect(checkNameAgeMismatch(withIdentities([{ name: "Sunita Menon", age: 52, gender: "F" }])).map((x) => x.evidence.check)).toEqual(["name"]);
    expect(checkNameAgeMismatch(withIdentities([{ name: "Geeta Menon", age: 52, gender: "M" }])).map((x) => x.evidence.check)).toEqual(["gender"]);
  });

  const onHandwrittenPage = (name: string, handwritten: boolean) => {
    const f = withIdentities([{ name, age: null, gender: null }]);
    const page = { pageId: "p0", docType: "prescription" as const, extraction: { handwritten } };
    return { ...f, pages: [page as unknown as (typeof f.pages)[number]] };
  };

  test("a one-letter misreading on a handwritten page is a low-severity reading variant", () => {
    expect(namesReadingVariant("Arvind Chavhan", "Arvind Chauhan")).toBe(true);
    const s = checkNameAgeMismatch(onHandwrittenPage("Geeta Menan", true));
    expect(s.map((x) => [x.type, x.severity])).toEqual([["name_spelling_variant", "low"]]);
  });

  test("the same misreading on a typed page, or a different name on a handwritten one, is still flagged", () => {
    expect(checkNameAgeMismatch(onHandwrittenPage("Geeta Menan", false)).map((x) => [x.type, x.severity])).toEqual([["name_age_mismatch", "high"]]);
    expect(checkNameAgeMismatch(onHandwrittenPage("Sunita Menon", true)).map((x) => [x.type, x.severity])).toEqual([["name_age_mismatch", "high"]]);
    expect(namesReadingVariant("Rahul Sharma", "Rohit Sharma")).toBe(false);
  });
});

describe("duplicate_bill", () => {
  test("altered copy of the same bill number inside a claim is high severity", () => {
    const f = buildFacts({
      lines: [
        { ...room(2), page: "a#1" },
        { description: "Pharmacy", category: "pharmacy", amount: 1_000, page: "a#1" },
        { ...room(2), page: "b#1" },
        { description: "Pharmacy", category: "pharmacy", amount: 9_000, page: "b#1" },
      ],
      printedTotal: null,
    });
    const s = runClaimChecks(f, { now: NOW }).filter((x) => x.type === "duplicate_bill");
    expect(s.map((x) => x.severity)).toEqual(["high"]);
  });

  const facts = buildFacts({ claimId: "NEW", hospital: "Sunrise Multispeciality Hospital, Pune", billNumber: "SUN/2026/96594", lines: [room(2)] });
  const prior = (p: Partial<PriorBill>): PriorBill => ({
    claimId: "OLD",
    externalId: "CLM900",
    hospital: "Sunrise Multispeciality Hospital, Pune",
    billNumber: "SUN/2026/11111",
    admissionDate: "2026-01-01",
    dischargeDate: "2026-01-03",
    totalBilledPaise: 1,
    ...p,
  });

  test("across claims: same hospital and bill number", () => {
    const s = checkCrossClaimDuplicates(facts, [prior({ billNumber: "sun/2026/96594", hospital: "Sunrise Hospital Pune" })]);
    expect(s).toMatchObject([{ type: "duplicate_bill", severity: "high", evidence: { match: "same_hospital_bill_number", otherExternalId: "CLM900" } }]);
  });

  test("across claims: same hospital, total and dates", () => {
    const s = checkCrossClaimDuplicates(facts, [prior({ totalBilledPaise: 1_000_000, admissionDate: "2026-10-01", dischargeDate: "2026-10-03" })]);
    expect(s.map((x) => x.evidence.match)).toEqual(["same_hospital_total_dates"]);
  });

  test("no match for another hospital, other dates, or the same claim", () => {
    expect(checkCrossClaimDuplicates(facts, [prior({ billNumber: "SUN/2026/96594", hospital: "Lotus Eye Centre, Jaipur" })])).toEqual([]);
    expect(checkCrossClaimDuplicates(facts, [prior({ totalBilledPaise: 1_000_000 })])).toEqual([]);
    expect(checkCrossClaimDuplicates(facts, [prior({ claimId: "NEW", billNumber: "SUN/2026/96594" })])).toEqual([]);
  });

  test("detectFraud combines claim checks with the prior-bill lookup", async () => {
    const s = await detectFraud(facts, { now: NOW, findPriorBills: async () => [prior({ billNumber: "SUN/2026/96594" })] });
    expect(s.map((x) => `${x.type}:${x.severity}`)).toEqual(["duplicate_bill:high"]);
  });
});

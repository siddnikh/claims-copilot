import { describe, expect, test } from "bun:test";
import type { AdjudicationResult, ClaimFacts, FraudSignalResult } from "@/lib/types";
import { detectFraud } from "@/lib/fraud";
import { adjudicate } from "@/lib/adjudication";
import { buildFacts, goldFacts, loadGold } from "@/lib/adjudication/fixtures";
import { SENIOR, SMART, rulesetForPlan } from "@/lib/adjudication/policies";
import {
  BIMA_BHAROSA_URL,
  OMBUDSMAN_LIST_URL,
  buildQueryLetter,
  buildSettlementLetter,
  claimDetailsFromFacts,
  containsFraudWording,
  filterMemberReasons,
  needsSettlementLetter,
  type LetterContext,
  type QueryLetterInput,
} from "./index";

const NOW = new Date("2026-12-22T00:00:00Z");

const context: LetterContext = {
  insurer: { name: "Starr Health Insurance Ltd.", irdaiRegistrationNumber: "999", address: "1 Test Road, Chennai 600001" },
  grievance: { officerName: "A. Rao", email: "grievance@starr.example", phone: "1800-000-0000", address: "1 Test Road, Chennai 600001" },
  officerName: "K. Iyer",
  date: "2026-12-23",
};

async function run(facts: ClaimFacts): Promise<{ result: AdjudicationResult; fraud: FraudSignalResult[] }> {
  const fraud = await detectFraud(facts, { now: NOW, findPriorBills: async () => [] });
  return { result: await adjudicate(facts, fraud), fraud };
}

async function letterFor(facts: ClaimFacts, extra: { crcApprovedOn?: string; override?: Partial<AdjudicationResult> } = {}) {
  const { result, fraud } = await run(facts);
  return buildSettlementLetter({
    result: { ...result, ...extra.override },
    member: facts.member!,
    claim: claimDetailsFromFacts(facts),
    context,
    policyWordingUrl: "https://starr.example/wording",
    crcApprovedOn: extra.crcApprovedOn,
    signalMessages: fraud.map((f) => f.message),
  });
}

function expectMemberSafe(markdown: string) {
  expect(containsFraudWording(markdown)).toBe(false);
  expect(markdown).not.toMatch(/fraud|tampered|suspicious/i);
  expect(markdown).not.toMatch(/clause 7\.4|Clause 7\.4|\| 7\.4 \|/);
  expect(markdown).not.toMatch(/keyword|officer to confirm|extraction/i);
}

function expectGrievanceAndAi(markdown: string) {
  expect(markdown).toContain("**If you disagree**");
  expect(markdown).toContain(BIMA_BHAROSA_URL);
  expect(markdown).toContain("Insurance Ombudsman");
  expect(markdown).toContain(OMBUDSMAN_LIST_URL);
  expect(markdown).toContain("Your documents were read with the help of software");
}

describe("settlement letter: gold partial CLM013 (Senior, cataract sub-limit and 20% co-pay)", () => {
  test("renders the deduction table, quotes clauses verbatim and stays member-safe", async () => {
    const letter = await letterFor(goldFacts("CLM013"));
    const md = letter.markdown;

    expect(letter.kind).toBe("settlement");
    expect(letter.subject).toBe("Settlement of your claim with deductions");
    expect(md).toContain("We have assessed your claim for ₹84,500. **We will pay ₹24,000.**");
    expect(md).toContain("| Diet charges for attendant | ₹600 | ₹0 | Non-payable: diet charges for attendant | 5.1 |");
    expect(md).toContain("| All other items (10) | ₹83,900 | ₹83,900 | Paid in full | |");
    expect(md).toContain("| | | | **Cataract sub-limit INR 30,000: −₹53,900** | 4.3 |");
    expect(md).toContain("| | | | **Co-pay 20%: −₹6,000** | 6.1 |");
    expect(md).toContain("| **Total** | **₹84,500** | **₹24,000** | | |");
    expect(md).toContain("Starr Senior Care, UIN STHHLIP26001V06");

    expect(letter.quotedClauses.map((c) => c.clause)).toEqual(["4.3", "5.1", "6.1"]);
    for (const id of ["4.3", "5.1", "6.1"]) {
      expect(letter.quotedClauses.find((c) => c.clause === id)!.text).toBe(SENIOR.clauses[id].text);
      expect(md).toContain(`"${SENIOR.clauses[id].text}"`);
    }
    expectMemberSafe(md);
    expectGrievanceAndAi(md);
  });
});

describe("rejection letter: cataract inside the 24-month waiting period (3.2)", () => {
  const facts = buildFacts({
    diagnosis: "Cataract (H25.9)",
    procedure: "Phacoemulsification with IOL",
    admission: "2026-10-15",
    discharge: "2026-10-16",
    firstPolicyStart: "2024-10-16",
    lines: [
      { description: "Room rent", category: "room_rent", qty: 1, rate: 3_000, amount: 3_000 },
      { description: "Surgeon fees", category: "surgeon", amount: 17_000 },
    ],
  });

  test("quotes 3.2 verbatim, states the reason and the CRC approval", async () => {
    const letter = await letterFor(facts, { crcApprovedOn: "2026-12-20" });
    const md = letter.markdown;
    expect(letter.kind).toBe("rejection");
    expect(letter.subject).toBe("Your claim cannot be paid");
    expect(md).toContain("**We will pay ₹0.** We are unable to pay this claim.");
    expect(md).toContain("**Reason:** Specific waiting period of 24 months: admitted 15 October 2026, covered from 16 October 2026.");
    expect(md).toContain(`**Clause 3.2 (Specific waiting period):** "${SMART.clauses["3.2"].text}"`);
    expect(md).toContain("approved by our Claims Review Committee on 20 December 2026");
    expect(md).not.toContain("| Bill item |");
    expectMemberSafe(md);
    expectGrievanceAndAi(md);
  });

  test("refuses without Claims Review Committee approval", async () => {
    await expect(letterFor(facts)).rejects.toThrow(/Claims Review Committee/);
  });
});

describe("consistency signals never reach the member", () => {
  test("a held claim (CLM008, total mismatch) gets no settlement letter", async () => {
    const { result } = await run(goldFacts("CLM008"));
    expect(result.decision).toBe("query");
    expect(needsSettlementLetter(result)).toBe(false);
    await expect(letterFor(goldFacts("CLM008"))).rejects.toThrow(/query letter/);
  });

  test("after an officer clears CLM008 and CLM016, the letters carry no signal text", async () => {
    for (const id of ["CLM008", "CLM016"]) {
      const { result, fraud } = await run(goldFacts(id));
      const letter = await letterFor(goldFacts(id), { override: { decision: "partial" } });
      for (const f of fraud) expect(letter.markdown).not.toContain(f.message);
      expect(letter.quotedClauses.map((c) => c.clause)).not.toContain("7.4");
      expect(result.reasons.some((r) => r.includes("clause 7.4"))).toBe(true);
      expectMemberSafe(letter.markdown);
    }
  });

  test("filterMemberReasons drops every signal reason and keeps the rest", async () => {
    const { result } = await run(goldFacts("CLM016"));
    expect(filterMemberReasons(result.reasons, "7.4")).toEqual(["Cataract sub-limit INR 40,000 (clause 4.3)"]);
    expect(filterMemberReasons(["Possible fraud", "Tampered bill", "Suspicious stamp", "Co-pay 20% (clause 6.1)"], "7.4")).toEqual(["Co-pay 20% (clause 6.1)"]);
  });

  test("a repeated bill page (CLM007) is not described as a duplicate", async () => {
    const letter = await letterFor(goldFacts("CLM007"));
    expect(letter.markdown).not.toMatch(/duplicate|twice/i);
    expect(letter.markdown).toContain("| **Total** | **₹84,900** | **₹83,900** | | |");
  });
});

describe("a letter for every claim where payable < billed", () => {
  test("approve with minor deductions (CLM017) still gets a deduction letter", async () => {
    const { result } = await run(goldFacts("CLM017"));
    expect(result.decision).toBe("approve");
    expect(needsSettlementLetter(result)).toBe(true);
    const letter = await letterFor(goldFacts("CLM017"));
    expect(letter.markdown).toContain("**We will pay ₹1,31,400.**");
  });

  test("every gold claim with a deduction renders, reconciles and is member-safe", async () => {
    let rendered = 0;
    for (const row of loadGold()) {
      const facts = goldFacts(row.claim_id);
      const { result } = await run(facts);
      if (!needsSettlementLetter(result)) continue;
      const letter = await letterFor(facts);
      const ruleset = rulesetForPlan(facts.member!.plan)!;
      for (const c of letter.quotedClauses) {
        expect(c.text).toBe(ruleset.clauses[c.clause].text);
        expect(letter.markdown).toContain(`"${c.text}"`);
      }
      expectMemberSafe(letter.markdown);
      rendered++;
    }
    expect(rendered).toBe(18);
  });
});

describe("query (deficiency) letter", () => {
  const base: QueryLetterInput = {
    claimId: "CLM021",
    policyNumber: "STH1234567",
    patientName: "Meena Iyer",
    submittedOn: "2026-12-18",
    recipient: { kind: "hospital", name: "Apollo Hospitals, Chennai" },
    missingDocuments: [
      "Final hospital bill with item-wise break-up, signed and stamped by the hospital",
      "Discharge summary showing admission and discharge dates",
      "Clearer copy of page 2 of the bill: the amounts are not readable",
    ],
    uploadUrl: "https://starr.example/upload",
    replyEmail: "claims@starr.example",
    contact: "1800-000-0001",
    context,
  };

  test("lists every missing document at one go, addressed to the hospital", () => {
    const letter = buildQueryLetter(base);
    const md = letter.markdown;
    expect(letter.kind).toBe("query");
    expect(letter.subject).toBe("Documents needed to complete claim CLM021");
    expect(md).toContain("To: Apollo Hospitals, Chennai · Claim CLM021 · Policy STH1234567 · Patient Meena Iyer");
    expect(md).toContain("received on 18 December 2026");
    expect(md).toContain("This is the complete list");
    expect(md).toContain(`1. ${base.missingDocuments[0]}\n2. ${base.missingDocuments[1]}\n3. ${base.missingDocuments[2]}`);
    expect(md).toContain("will not be closed or rejected only because these documents are late");
    expect(md).not.toContain("already requested");
    expect(md).toContain(BIMA_BHAROSA_URL);
    expect(md).toContain("Insurance Ombudsman");
    expect(md).toContain("Your documents were read with the help of software");
    expectMemberSafe(md);
  });

  test("a member letter says the hospital was asked first", () => {
    const md = buildQueryLetter({ ...base, recipient: { kind: "member", name: "Meena Iyer" }, alreadyRequestedFrom: { name: "Apollo Hospitals, Chennai", date: "2026-12-19" } }).markdown;
    expect(md).toContain("We have already requested these from Apollo Hospitals, Chennai on 19 December 2026.");
  });

  test("refuses a member letter before the hospital is asked, an empty list, or internal wording", () => {
    expect(() => buildQueryLetter({ ...base, recipient: { kind: "member", name: "Meena Iyer" } })).toThrow(/hospital or TPA first/);
    expect(() => buildQueryLetter({ ...base, missingDocuments: [" "] })).toThrow(/at least one/);
    expect(() => buildQueryLetter({ ...base, missingDocuments: ["Explanation: bill total does not match its line items (clause 7.4)"] })).toThrow(/consistency signal/);
    expect(() => buildQueryLetter({ ...base, missingDocuments: ["Original bill, held for internal review"] })).toThrow(/internal review/);
  });
});

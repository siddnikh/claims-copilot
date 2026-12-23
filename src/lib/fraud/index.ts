import { FRAUD_FLAGS, type ClaimFacts, type FraudFlag, type FraudSignalResult } from "@/lib/types";
import { billedPaise, hospitalsMatch } from "@/lib/claim-utils";
import { billNumbersOf, checkCrossClaimDuplicates, runClaimChecks, type PriorBill } from "./checks";

export type FraudDeps = {
  now?: Date;
  // Other claims that could share this claim's bill. Defaults to a database lookup.
  findPriorBills?: (facts: ClaimFacts) => Promise<PriorBill[]>;
};

// Deterministic checks. Cross-claim checks (duplicate bills) read other claims from the database.
export async function detectFraud(facts: ClaimFacts, deps: FraudDeps = {}): Promise<FraudSignalResult[]> {
  const priors = await (deps.findPriorBills ?? findPriorBillsInDb)(facts);
  return [...runClaimChecks(facts, { now: deps.now }), ...checkCrossClaimDuplicates(facts, priors)];
}

// Low-severity signals (a bill page repeated inside one claim) are shown to officers but not reported as fraud flags.
export function reportedFraudFlags(fraud: FraudSignalResult[]): FraudFlag[] {
  return [
    ...new Set(
      fraud
        .filter((f) => f.severity !== "low")
        .map((f) => f.type)
        .filter((t): t is FraudFlag => (FRAUD_FLAGS as readonly string[]).includes(t)),
    ),
  ];
}

const FIELD_NAMES = ["billNumber", "hospital", "admissionDate", "dischargeDate"] as const;

// Candidates: claims with one of our bill numbers (ExtractedField "billNumber"), or with the same
// totalBilledPaise. checkCrossClaimDuplicates then decides which candidates are real duplicates.
export async function findPriorBillsInDb(facts: ClaimFacts): Promise<PriorBill[]> {
  const { db } = await import("@/lib/db");
  const billNumbers = billNumbersOf(facts);
  const rawNumbers = [facts.billNumber.value, ...facts.pages.map((p) => p.extraction.bill_number)].filter((b): b is string => !!b);
  const total = billedPaise(facts);

  const [byBill, byTotal] = await Promise.all([
    billNumbers.length
      ? // Exact case-insensitive match on the (name, lower(value)) index. Prisma's insensitive mode
        // compiles to ILIKE, which treats _ and % in a bill number as wildcards and cannot use the index.
        db.$queryRaw<{ claimId: string }[]>`
          SELECT "claimId" FROM "ExtractedField"
          WHERE name = 'billNumber' AND lower(value) = ANY(${[...new Set(rawNumbers.map((b) => b.toLowerCase()))]}::text[])
            AND "claimId" <> ${facts.claimId}
          LIMIT 50`
      : Promise.resolve([]),
    total > 0
      ? db.claim.findMany({ where: { totalBilledPaise: total, id: { not: facts.claimId } }, select: { id: true }, take: 50 })
      : Promise.resolve([]),
  ]);
  const ids = [...new Set([...byBill.map((r) => r.claimId), ...byTotal.map((r) => r.id)])];
  if (!ids.length) return [];

  const claims = await db.claim.findMany({
    where: { id: { in: ids } },
    select: { id: true, externalId: true, totalBilledPaise: true, fieldsList: { where: { name: { in: [...FIELD_NAMES] } }, select: { name: true, value: true } } },
  });
  return claims
    .map((c) => {
      const field = (name: (typeof FIELD_NAMES)[number]) => c.fieldsList.find((f) => f.name === name)?.value ?? null;
      return {
        claimId: c.id,
        externalId: c.externalId,
        hospital: field("hospital"),
        billNumber: field("billNumber"),
        admissionDate: field("admissionDate"),
        dischargeDate: field("dischargeDate"),
        totalBilledPaise: c.totalBilledPaise,
      };
    })
    .filter((p) => !p.hospital || !facts.hospital.value || hospitalsMatch(p.hospital, facts.hospital.value));
}

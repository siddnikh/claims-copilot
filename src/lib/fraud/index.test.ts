import { afterAll, describe, expect, test } from "bun:test";
import { buildFacts } from "@/lib/adjudication/fixtures";
import { db } from "@/lib/db";
import { cleanupTestClaims } from "@/lib/testing/claims";
import { findPriorBillsInDb } from "./index";

// Uses the local Postgres from .env; every claim created here has a TEST-FRAUD- externalId and is cleaned up afterwards.
const createdClaims: string[] = [];
const run = crypto.randomUUID().slice(0, 8).toUpperCase();

afterAll(async () => {
  if (createdClaims.length) await cleanupTestClaims({ id: { in: createdClaims } });
});

async function priorClaim(billNumber: string) {
  const claim = await db.claim.create({
    data: {
      externalId: `TEST-FRAUD-${crypto.randomUUID()}`,
      policyNumber: "STH2400074",
      fieldsList: { create: [{ name: "billNumber", value: billNumber }] },
    },
  });
  createdClaims.push(claim.id);
  return claim.id;
}

describe.skipIf(!process.env.DATABASE_URL)("findPriorBillsInDb", () => {
  test("matches bill numbers exactly, ignoring case, with _ and % taken literally", async () => {
    const exact = await priorClaim(`inv_${run}%`);
    await priorClaim(`INVX${run}%`);
    await priorClaim(`INV_${run}9999`);

    const facts = buildFacts({ claimId: "NEW", billNumber: `INV_${run}%`, lines: [{ description: "Room rent", category: "room_rent", amount: 1_234.57 }] });
    const priors = await findPriorBillsInDb(facts);

    expect(priors.map((p) => p.claimId)).toEqual([exact]);
  });
});

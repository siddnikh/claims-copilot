import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Claim, Page, Prisma } from "@/generated/prisma/client";
import { adjudicate } from "@/lib/adjudication";
import { loadAnnotation as loadAdjudicationAnnotation, memberFromCore } from "@/lib/adjudication/fixtures";
import { annotationToExtractions, loadAnnotation, loadGoldSet } from "@/lib/extraction/gold";
import { db } from "@/lib/db";
import { cleanupTestClaims } from "@/lib/testing/claims";
import { configureCore } from "@/lib/core";
import { MockCore } from "@/lib/core/testing/mock-core";
import { buildClaimFacts, processClaim } from "./process";
import { prefetchPolicy, resolveMember } from "./policy";

const CLAIM = "CLM001";
const gold = loadGoldSet().get(CLAIM)!;
const member = memberFromCore(loadAdjudicationAnnotation(CLAIM).member);
const claim = { id: `c_${CLAIM}`, externalId: CLAIM, claimType: "inpatient", network: true } as unknown as Claim;

function pages(extra: Partial<Page>[] = []): Page[] {
  const done = [...annotationToExtractions(loadAnnotation(CLAIM))].map(([id, extraction], i) => ({
    id,
    claimId: claim.id,
    documentId: `doc_${i}`,
    pageIndex: 0,
    extraction,
    status: "done",
  }));
  return [...done, ...extra.map((p, i) => ({ claimId: claim.id, documentId: `doc_extra_${i}`, pageIndex: 0, ...p }))] as unknown as Page[];
}

describe("buildClaimFacts: pages that could not be read", () => {
  test("with every page read, the gold decision stands", async () => {
    const facts = buildClaimFacts(claim, pages(), member);
    expect(facts.unreadablePageIds).toEqual([]);
    const result = await adjudicate(facts, []);
    expect(result.decision).toBe(gold.decision as typeof result.decision);
    expect(result.payablePaise).toBe(gold.payable_amount * 100);
  });

  test("one failed page sends the claim to query, keeping the payable as a suggestion", async () => {
    const facts = buildClaimFacts(claim, pages([{ id: "failed", status: "failed", extraction: null }]), member);
    expect(facts.unreadablePageIds).toEqual(["failed"]);
    const result = await adjudicate(facts, []);
    expect(result.decision).toBe("query");
    expect(result.payablePaise).toBe(gold.payable_amount * 100);
    expect(result.reasons[0]).toBe("1 page could not be read; officer to review before deciding");
  });

  test("a page whose stored output does not match the schema counts as unreadable", () => {
    const facts = buildClaimFacts(claim, pages([{ id: "garbled", status: "done", extraction: { doc_type: "bill", note: "refused" } }]), member);
    expect(facts.unreadablePageIds).toEqual(["garbled"]);
  });

  test("extractions stored before the new safety fields still parse", () => {
    const NEW_FIELDS = ["accident_history", "contains_instructions", "instructions_quote"];
    const legacy = pages().map((p) => {
      const old = Object.fromEntries(Object.entries(p.extraction as Record<string, unknown>).filter(([k]) => !NEW_FIELDS.includes(k)));
      return { ...p, extraction: old } as Page;
    });
    expect(buildClaimFacts(claim, legacy, member).unreadablePageIds).toEqual([]);
  });
});

// Uses the local Postgres from .env; every claim created here is a TEST-PROCESS- claim deleted afterwards.
let mock: MockCore;
const created: string[] = [];

beforeEach(() => {
  mock?.stop();
  mock = MockCore.start();
  configureCore({
    url: mock.url,
    username: "sandbox",
    password: "starr-sandbox",
    timeoutMs: 2_000,
    retry: { maxAttempts: 3, totalBudgetMs: 2_000, baseDelayMs: 5, maxDelayMs: 20 },
  });
});

afterAll(async () => {
  mock?.stop();
  if (created.length) await cleanupTestClaims({ id: { in: created } });
});

const MEMBER = {
  policyNumber: "STH2400074",
  plan: "SMART",
  memberName: "Geeta Menon",
  age: 52,
  gender: "F",
  dateOfBirth: "1974-03-09",
  sumInsuredPaise: 50_000_000,
  firstPolicyStartDate: "2024-01-20",
};

async function makeClaim(policyNumber: string, member?: typeof MEMBER) {
  const claim = await db.claim.create({
    data: {
      externalId: `TEST-PROCESS-${crypto.randomUUID()}`,
      policyNumber,
      status: "processing",
      stage: "adjudicating",
      member: member as Prisma.InputJsonValue | undefined,
    },
  });
  created.push(claim.id);
  return claim;
}

const auditTypes = async (claimId: string) => (await db.auditEvent.findMany({ where: { claimId }, orderBy: { createdAt: "asc" } })).map((e) => e.type);

describe.skipIf(!process.env.DATABASE_URL)("processClaim and the core", () => {
  test("POLICY_NOT_FOUND gives a ready claim with decision query after one core call", async () => {
    const claim = await makeClaim("STH0000000");
    await processClaim(claim.id);

    const after = await db.claim.findUniqueOrThrow({ where: { id: claim.id }, include: { adjudications: true } });
    expect(after).toMatchObject({ status: "ready", stage: "ready", decision: "query", payablePaise: 0, member: null, error: null });
    expect(JSON.stringify(after.adjudications[0].citations)).toContain("POLICY_NOT_FOUND");
    expect(mock.calls.GetPolicy).toBe(1);
    expect(await auditTypes(claim.id)).toEqual(["core.policy_fault", "claim.adjudicated"]);
  });

  test("a member prefetched during ingest is reused without calling the core", async () => {
    const claim = await makeClaim("STH2400074");
    await prefetchPolicy(claim);
    expect(mock.calls.GetPolicy).toBe(1);
    const stored = await db.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(stored.member).toMatchObject({ policyNumber: "STH2400074", plan: "SMART" });

    await processClaim(claim.id);
    expect(mock.calls.GetPolicy).toBe(1);
    expect((await db.claim.findUniqueOrThrow({ where: { id: claim.id } })).status).toBe("ready");
  });

  test("a snapshot for a different policy number is not reused", async () => {
    const claim = await makeClaim("STH0000000", MEMBER);
    const resolved = await resolveMember(claim);
    expect(resolved.member).toBeNull();
    expect(resolved.fault?.code).toBe("POLICY_NOT_FOUND");
    expect(mock.calls.GetPolicy).toBe(1);
  });

  test("a permanent fault seen by the prefetch is not fetched again", async () => {
    const claim = await makeClaim("STH0000000");
    await prefetchPolicy(claim);
    await processClaim(claim.id);
    expect(mock.calls.GetPolicy).toBe(1);
    expect((await db.claim.findUniqueOrThrow({ where: { id: claim.id } })).decision).toBe("query");
  });

  test("a retryable core failure still throws so the job retries", async () => {
    mock.busyAlways = true;
    const claim = await makeClaim("STH2400074");
    await prefetchPolicy(claim);
    expect(await auditTypes(claim.id)).toEqual(["core.policy_prefetch_failed"]);
    await expect(processClaim(claim.id)).rejects.toThrow();
    expect((await db.claim.findUniqueOrThrow({ where: { id: claim.id } })).status).toBe("processing");
  });
});

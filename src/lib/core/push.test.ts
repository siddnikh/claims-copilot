import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { configureCore, submitDecision } from "@/lib/core";
import { deriveRequestId, pushDecision, reconcile } from "@/lib/core/push";
import { MockCore } from "@/lib/core/testing/mock-core";
import { db } from "@/lib/db";
import { cleanupTestClaims } from "@/lib/testing/claims";

// Uses the local Postgres from .env; every row created here hangs off a TEST-CORE- claim. The claims
// stay behind: they carry audit events, and the database refuses to delete those.
const mock = MockCore.start();
const createdClaims: string[] = [];

afterAll(async () => {
  mock.stop();
  if (createdClaims.length) await cleanupTestClaims({ id: { in: createdClaims } });
});

beforeEach(() => {
  configureCore({
    url: mock.url,
    username: "sandbox",
    password: "starr-sandbox",
    timeoutMs: 2_000,
    retry: { maxAttempts: 6, totalBudgetMs: 10_000, baseDelayMs: 5, maxDelayMs: 20 },
  });
});

async function makeClaim(data: { decision?: "approve" | "partial" | "reject" | "query"; payablePaise?: number; officerDecision?: "approve" | "partial" | "reject" | "query"; officerPayablePaise?: number }) {
  const claim = await db.claim.create({
    data: { externalId: `TEST-CORE-${crypto.randomUUID()}`, policyNumber: "STH2400074", status: "ready", ...data },
  });
  createdClaims.push(claim.id);
  return claim;
}

const submissionsFor = (externalId: string) => [...mock.submissions.values()].filter((s) => s.claimId === externalId);
const auditTypes = async (claimId: string) => (await db.auditEvent.findMany({ where: { claimId }, orderBy: { createdAt: "asc" } })).map((e) => e.type);

describe.skipIf(!process.env.DATABASE_URL)("pushDecision", () => {
  test("two pushes create one core submission and one row", async () => {
    const claim = await makeClaim({ decision: "partial", payablePaise: 1_234_550 });
    const first = await pushDecision(claim.id);
    const second = await pushDecision(claim.id);

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.referenceNumber).toBe(first.referenceNumber);
    expect(second.alreadySubmitted).toBe(true);
    expect(submissionsFor(claim.externalId)).toHaveLength(1);
    expect(submissionsFor(claim.externalId)[0]).toMatchObject({ decision: "PARTIAL", amount: "12345.50" });

    const rows = await db.coreSubmission.findMany({ where: { claimId: claim.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "submitted", referenceNumber: first.referenceNumber, coreStatus: "RECORDED", attempts: 1, lastError: null });
    expect(await auditTypes(claim.id)).toEqual(["core.submitted"]);
  });

  test("concurrent pushes still yield one core submission", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 50_000 });
    const results = await Promise.all([pushDecision(claim.id), pushDecision(claim.id), pushDecision(claim.id)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(new Set(results.map((r) => (r.ok ? r.referenceNumber : null))).size).toBe(1);
    expect(submissionsFor(claim.externalId)).toHaveLength(1);
    expect(await db.coreSubmission.count({ where: { claimId: claim.id } })).toBe(1);
  });

  test("re-running after a crash between the core call and the DB update does not duplicate", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 70_000 });
    const requestId = deriveRequestId(claim.id, "approve", 70_000);
    // Simulate the crash: the pending row exists and the core already recorded the submission.
    await db.coreSubmission.create({ data: { claimId: claim.id, requestId, decision: "approve", payablePaise: 70_000, remarks: "Decision: approve" } });
    const crashed = await submitDecision({ claimId: claim.externalId, decision: "approve", payablePaise: 70_000, remarks: "Decision: approve", requestId });

    const result = await pushDecision(claim.id);
    expect(result.ok && result.referenceNumber).toBe(crashed.referenceNumber);
    expect(submissionsFor(claim.externalId)).toHaveLength(1);
  });

  test("officer override wins and gets its own request id", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 90_000, officerDecision: "partial", officerPayablePaise: 60_000 });
    const result = await pushDecision(claim.id);
    expect(result.ok && result.requestId).toBe(deriveRequestId(claim.id, "partial", 60_000));
    expect(submissionsFor(claim.externalId)[0]).toMatchObject({ decision: "PARTIAL", amount: "600.00" });
  });

  test("busy core: retried inside the call, recorded once", async () => {
    const claim = await makeClaim({ decision: "reject" });
    mock.busyNext = 2;
    const result = await pushDecision(claim.id);
    expect(result.ok).toBe(true);
    expect(submissionsFor(claim.externalId)[0]).toMatchObject({ decision: "REJECT", amount: "0.00" });
  });

  test("retryable failure keeps the row pending and rethrows for the queue", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 10_000 });
    mock.busyAlways = true;
    await expect(pushDecision(claim.id)).rejects.toThrow(/gave up/);
    mock.busyAlways = false;
    const row = await db.coreSubmission.findFirstOrThrow({ where: { claimId: claim.id } });
    expect(row.status).toBe("pending");
    expect(row.lastError).toContain("SYSTEM_BUSY");
    expect(await auditTypes(claim.id)).toEqual(["core.submit_failed"]);

    const retry = await pushDecision(claim.id);
    expect(retry.ok).toBe(true);
    expect((await db.coreSubmission.findFirstOrThrow({ where: { claimId: claim.id } })).attempts).toBe(2);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("reconcile", () => {
  test("stores the core's view and audits a match", async () => {
    const claim = await makeClaim({ decision: "partial", payablePaise: 1_234_550 });
    await pushDecision(claim.id);
    const result = await reconcile(claim.id);
    expect(result).toMatchObject({ skipped: false, matched: true, coreStatus: "DECIDED", corePayablePaise: 1_234_550 });
    const row = await db.coreSubmission.findFirstOrThrow({ where: { claimId: claim.id } });
    expect(row.corePayablePaise).toBe(1_234_550);
    expect(row.reconciledAt).not.toBeNull();
    expect(await auditTypes(claim.id)).toEqual(["core.submitted", "core.reconciled"]);
  });

  test("audits core.mismatch when the core's amount disagrees", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 80_000 });
    await pushDecision(claim.id);
    mock.claims.get(claim.externalId)!.amount = "700";
    const result = await reconcile(claim.id);
    expect(result.skipped === false && result.matched).toBe(false);
    const event = await db.auditEvent.findFirstOrThrow({ where: { claimId: claim.id, type: "core.mismatch" } });
    expect((event.payload as { mismatches: string[] }).mismatches[0]).toContain("payable 70000");
  });

  test("skips claims that were never submitted", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 1 });
    expect(await reconcile(claim.id)).toEqual({ skipped: true, reason: "no submitted decision" });
  });
});

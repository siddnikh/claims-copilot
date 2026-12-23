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
  // Officer actions reference these users and cannot be deleted, so the users are deactivated instead.
  if (createdUsers.length) await db.user.updateMany({ where: { id: { in: createdUsers } }, data: { active: false } });
});

let officer: { id: string };
let lead: { id: string };

beforeEach(async () => {
  officer ??= await makeUser("officer");
  lead ??= await makeUser("team_lead");
  configureCore({
    url: mock.url,
    username: "sandbox",
    password: "starr-sandbox",
    timeoutMs: 2_000,
    retry: { maxAttempts: 6, totalBudgetMs: 10_000, baseDelayMs: 5, maxDelayMs: 20 },
  });
});

type Kind = "approve" | "partial" | "reject" | "query";
const createdUsers: string[] = [];

async function makeUser(role: "officer" | "team_lead" | "admin") {
  const user = await db.user.create({ data: { email: `test-core-${crypto.randomUUID()}@example.test`, name: `Test ${role}`, role } });
  createdUsers.push(user.id);
  return user;
}

// A claim with an adjudication and, unless officer is null, an officer action putting a decision in force.
async function makeClaim(data: { decision?: Kind; payablePaise?: number; officerDecision?: Kind; officerPayablePaise?: number }, officer: { id: string } | null = null) {
  const claim = await db.claim.create({
    data: { externalId: `TEST-CORE-${crypto.randomUUID()}`, policyNumber: "STH2400074", status: "ready", ...data },
  });
  createdClaims.push(claim.id);
  const adjudication = await db.adjudication.create({
    data: {
      claimId: claim.id,
      engineVersion: "test",
      rulesetVersion: "test",
      decision: data.decision ?? "approve",
      payablePaise: data.payablePaise ?? 0,
      billedPaise: data.payablePaise ?? 0,
      lines: [],
      steps: [],
      citations: { citations: [], reasons: [] },
    },
  });
  let action = null;
  if (officer !== null) {
    const toDecision = data.officerDecision ?? data.decision ?? "approve";
    action = await decide(claim.id, adjudication.id, officer.id, toDecision, data.officerPayablePaise ?? data.payablePaise ?? 0, data.officerDecision ? "override" : "approve");
  }
  return { ...claim, adjudicationId: adjudication.id, action };
}

async function decide(claimId: string, adjudicationId: string, officerId: string, toDecision: Kind, toPaise: number, action: "approve" | "override" = "override") {
  await db.claim.update({ where: { id: claimId }, data: { officerDecision: toDecision, officerPayablePaise: toPaise, officerId } });
  return db.officerAction.create({ data: { claimId, officerId, action, toDecision, toPaise, reason: action === "override" ? "Officer note for the core" : null, details: { adjudicationId } } });
}

const signoff = (claimId: string, officerId: string, decisionActionId: string) =>
  db.officerAction.create({ data: { claimId, officerId, action: "signoff", details: { decisionActionId } } });

const submissionsFor = (externalId: string) => [...mock.submissions.values()].filter((s) => s.claimId === externalId);
const auditTypes = async (claimId: string) => (await db.auditEvent.findMany({ where: { claimId }, orderBy: { createdAt: "asc" } })).map((e) => e.type);

describe.skipIf(!process.env.DATABASE_URL)("pushDecision", () => {
  test("two pushes create one core submission and one row", async () => {
    const claim = await makeClaim({ decision: "partial", payablePaise: 1_234_550 }, officer);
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
    const claim = await makeClaim({ decision: "approve", payablePaise: 50_000 }, officer);
    const results = await Promise.all([pushDecision(claim.id), pushDecision(claim.id), pushDecision(claim.id)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(new Set(results.map((r) => (r.ok ? r.referenceNumber : null))).size).toBe(1);
    expect(submissionsFor(claim.externalId)).toHaveLength(1);
    expect(await db.coreSubmission.count({ where: { claimId: claim.id } })).toBe(1);
  });

  test("re-running after a crash between the core call and the DB update does not duplicate", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 70_000 }, officer);
    const requestId = deriveRequestId(claim.id, "approve", 70_000, claim.action!.id);
    // Simulate the crash: the pending row exists and the core already recorded the submission.
    await db.coreSubmission.create({ data: { claimId: claim.id, requestId, decision: "approve", payablePaise: 70_000, remarks: "Decision: approve" } });
    const crashed = await submitDecision({ claimId: claim.externalId, decision: "approve", payablePaise: 70_000, remarks: "Decision: approve", requestId });

    const result = await pushDecision(claim.id);
    expect(result.ok && result.referenceNumber).toBe(crashed.referenceNumber);
    expect(submissionsFor(claim.externalId)).toHaveLength(1);
  });

  test("officer override wins and gets its own request id", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 90_000, officerDecision: "partial", officerPayablePaise: 60_000 }, officer);
    const result = await pushDecision(claim.id);
    expect(result.ok && result.requestId).toBe(deriveRequestId(claim.id, "partial", 60_000, claim.action!.id));
    expect(submissionsFor(claim.externalId)[0]).toMatchObject({ decision: "PARTIAL", amount: "600.00" });
  });

  test("busy core: retried inside the call, recorded once", async () => {
    const claim = await makeClaim({ decision: "reject" }, officer);
    await signoff(claim.id, lead.id, claim.action!.id);
    mock.busyNext = 2;
    const result = await pushDecision(claim.id);
    expect(result.ok).toBe(true);
    expect(submissionsFor(claim.externalId)[0]).toMatchObject({ decision: "REJECT", amount: "0.00" });
  });

  test("retryable failure keeps the row pending and rethrows for the queue", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 10_000 }, officer);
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

describe.skipIf(!process.env.DATABASE_URL)("pushDecision gate", () => {
  const refused = async (claimId: string, pattern: RegExp) => {
    const result = await pushDecision(claimId);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.permanent).toBe(true);
    expect(result.error).toMatch(pattern);
  };

  test("refuses an engine decision no officer acted on, and sends nothing", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 50_000 });
    await refused(claim.id, /No officer has approved/);
    expect(submissionsFor(claim.externalId)).toHaveLength(0);
    expect(await db.coreSubmission.count({ where: { claimId: claim.id } })).toBe(0);
    expect(await auditTypes(claim.id)).toEqual(["core.push_refused"]);
  });

  test("refuses when the officer acted on an older adjudication", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 50_000 }, officer);
    await db.adjudication.create({
      data: { claimId: claim.id, engineVersion: "test", rulesetVersion: "test", decision: "partial", payablePaise: 40_000, billedPaise: 50_000, lines: [], steps: [], citations: {} },
    });
    await refused(claim.id, /current adjudication/);
  });

  test("refuses after the officer undid the decision", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 50_000 }, officer);
    await db.officerAction.create({ data: { claimId: claim.id, officerId: officer.id, action: "undo" } });
    await refused(claim.id, /No officer has approved/);
  });

  test("refuses a rejection without a team lead sign-off", async () => {
    const claim = await makeClaim({ decision: "reject" }, officer);
    await refused(claim.id, /needs a team lead's sign-off/);
    expect(submissionsFor(claim.externalId)).toHaveLength(0);
  });

  test("refuses a rejection signed off by the maker", async () => {
    const claim = await makeClaim({ decision: "reject" }, lead);
    await signoff(claim.id, lead.id, claim.action!.id);
    await refused(claim.id, /someone other than the officer/);
  });

  test("refuses a rejection signed off by an officer who is not a team lead", async () => {
    const other = await makeUser("officer");
    const claim = await makeClaim({ decision: "reject" }, officer);
    await signoff(claim.id, other.id, claim.action!.id);
    await refused(claim.id, /signed off by a team lead/);
  });

  test("a sign-off for an earlier decision does not carry over to a new one", async () => {
    const claim = await makeClaim({ decision: "reject" }, officer);
    await signoff(claim.id, lead.id, claim.action!.id);
    await db.officerAction.create({ data: { claimId: claim.id, officerId: lead.id, action: "reopen", reason: "Member sent new papers" } });
    await decide(claim.id, claim.adjudicationId, officer.id, "reject", 0);
    await refused(claim.id, /needs a team lead's sign-off/);
  });

  test("a rejection signed off by a different team lead is sent", async () => {
    const claim = await makeClaim({ decision: "reject" }, officer);
    await signoff(claim.id, lead.id, claim.action!.id);
    const result = await pushDecision(claim.id);
    expect(result.ok).toBe(true);
    expect(submissionsFor(claim.externalId)[0]).toMatchObject({ decision: "REJECT", amount: "0.00" });
  });

  test("an approval above the officer's limit needs a sign-off too", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 50_000 });
    const action = await db.officerAction.create({
      data: { claimId: claim.id, officerId: officer.id, action: "approve", toDecision: "approve", toPaise: 50_000, details: { adjudicationId: claim.adjudicationId, requiresSignoff: true } },
    });
    await refused(claim.id, /This decision needs a team lead's sign-off/);
    await signoff(claim.id, lead.id, action.id);
    expect((await pushDecision(claim.id)).ok).toBe(true);
  });

  test("a changed decision after reopening is a new submission that amends the first", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 50_000 }, officer);
    const first = await pushDecision(claim.id);
    expect(first.ok).toBe(true);
    await db.officerAction.create({ data: { claimId: claim.id, officerId: lead.id, action: "reopen", reason: "Hospital corrected the bill" } });
    await decide(claim.id, claim.adjudicationId, officer.id, "partial", 45_000);
    const second = await pushDecision(claim.id);
    expect(second.ok && first.ok && second.requestId !== first.requestId).toBe(true);
    expect(submissionsFor(claim.externalId)).toHaveLength(2);
    const rows = await db.coreSubmission.findMany({ where: { claimId: claim.id }, orderBy: { createdAt: "asc" } });
    expect(rows[1].remarks).toStartWith(`Amends core ref ${first.ok ? first.referenceNumber : ""}.`);

    // Changing back to the first decision is a third submission, not a replay of the first RequestId.
    await db.officerAction.create({ data: { claimId: claim.id, officerId: lead.id, action: "reopen", reason: "Correction withdrawn" } });
    await decide(claim.id, claim.adjudicationId, officer.id, "approve", 50_000, "approve");
    const third = await pushDecision(claim.id);
    expect(third.ok && first.ok && third.requestId !== first.requestId && !third.alreadySubmitted).toBe(true);
    expect(submissionsFor(claim.externalId)).toHaveLength(3);
  });

  test("a query is never sent to the core", async () => {
    const claim = await makeClaim({ decision: "query", officerDecision: "query", officerPayablePaise: 0 }, officer);
    await refused(claim.id, /not a decision/);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("reconcile", () => {
  test("stores the core's view and audits a match", async () => {
    const claim = await makeClaim({ decision: "partial", payablePaise: 1_234_550 }, officer);
    await pushDecision(claim.id);
    const result = await reconcile(claim.id);
    expect(result).toMatchObject({ skipped: false, matched: true, coreStatus: "DECIDED", corePayablePaise: 1_234_550 });
    const row = await db.coreSubmission.findFirstOrThrow({ where: { claimId: claim.id } });
    expect(row.corePayablePaise).toBe(1_234_550);
    expect(row.reconciledAt).not.toBeNull();
    expect(await auditTypes(claim.id)).toEqual(["core.submitted", "core.reconciled"]);
  });

  test("audits core.mismatch when the core's amount disagrees", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 80_000 }, officer);
    await pushDecision(claim.id);
    mock.claims.get(claim.externalId)!.amount = "700";
    const result = await reconcile(claim.id);
    expect(result.skipped === false && result.matched).toBe(false);
    const event = await db.auditEvent.findFirstOrThrow({ where: { claimId: claim.id, type: "core.mismatch" } });
    expect((event.payload as { mismatches: string[] }).mismatches[0]).toContain("payable 70000");
  });

  test("skips claims that were never submitted", async () => {
    const claim = await makeClaim({ decision: "approve", payablePaise: 1 }, officer);
    expect(await reconcile(claim.id)).toEqual({ skipped: true, reason: "no submitted decision" });
  });
});

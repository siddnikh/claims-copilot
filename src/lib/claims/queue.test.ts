import { afterAll, describe, expect, mock, test } from "bun:test";

mock.module("server-only", () => ({}));
const { db } = await import("@/lib/db");
const { AssignError, assignToSelf, decidedSince, loadQueue, matchesFilters, pickNext, reassignClaims, tabsOf, toQueueRow } = await import("@/lib/claims/queue");
const { parseQueueParams, queueSearch } = await import("@/lib/claims/queue-params");
type QueueRecord = import("@/lib/claims/queue").QueueRecord;

const officer = { id: "u-officer", role: "officer" as const };
const lead = { id: "u-lead", role: "team_lead" as const };

function record(over: Partial<QueueRecord> = {}): QueueRecord {
  return {
    id: "c1",
    externalId: "CLM001",
    status: "ready",
    stage: "ready",
    progress: 100,
    error: null,
    member: { memberName: "Ramesh Kumar", age: 46, gender: "Male", plan: "Smart", sumInsuredPaise: 50_000_000 },
    fields: { patient_name: "Ramesh K" },
    network: true,
    totalBilledPaise: 4_150_000,
    decision: "approve",
    payablePaise: 4_150_000,
    officerDecision: null,
    officerPayablePaise: null,
    officerId: null,
    fraudFlags: [],
    workflowState: "none",
    receivedAt: new Date("2026-12-20T05:00:00Z"),
    intimatedAt: null,
    decidedAt: null,
    updatedAt: new Date("2026-12-20T06:00:00Z"),
    assignedAt: null,
    assignedTo: null,
    pages: [
      { status: "done", confidence: 0.95, handwritten: false, language: "en" },
      { status: "done", confidence: 0.96, handwritten: false, language: "en" },
    ],
    fraudSignals: [],
    fieldsList: [{ value: "Sunrise Hospital" }],
    coreSubmissions: [],
    officerActions: [],
    ...over,
  };
}

describe("queue rows", () => {
  test("a clean ready claim is unassigned, not in needs review", () => {
    const row = toQueueRow(record());
    expect(row.chip).toEqual({ kind: "ready" });
    expect(row.patientName).toBe("Ramesh K");
    expect(row.plan).toBe("SMART");
    expect(row.hospital).toBe("Sunrise Hospital");
    expect(tabsOf(row, officer)).toEqual(["unassigned"]);
  });

  test("copilot query, high fraud, failed or low-confidence pages all land in needs review", () => {
    const cases = [
      record({ decision: "query" }),
      record({ fraudSignals: [{ type: "total_mismatch", severity: "high" }] }),
      record({ pages: [{ status: "failed", confidence: null, handwritten: null, language: null }] }),
      record({ pages: [{ status: "done", confidence: 0.5, handwritten: false, language: "en" }] }),
    ];
    for (const c of cases) expect(tabsOf(toQueueRow(c), lead)).toContain("needs_review");
    // Low-severity signals are shown but never make a claim "needs review".
    expect(tabsOf(toQueueRow(record({ fraudSignals: [{ type: "duplicate_bill", severity: "low" }] })), lead)).not.toContain("needs_review");
  });

  test("handwritten and Hindi pages count as pages to check, and as hard pages", () => {
    const row = toQueueRow(record({ pages: [{ status: "done", confidence: 0.97, handwritten: false, language: "hi" }] }));
    expect(row.pagesToCheck).toBe(1);
    expect(row.lowConfidencePages).toBe(0);
    expect(row.hardPages).toBe(true);
  });

  test("processing shows reading progress from pages", () => {
    const row = toQueueRow(
      record({
        status: "processing",
        decision: null,
        pages: [
          { status: "done", confidence: 0.9, handwritten: false, language: "en" },
          { status: "pending", confidence: null, handwritten: null, language: null },
        ],
      }),
    );
    expect(row.chip).toEqual({ kind: "reading", done: 1, total: 2, progress: 100 });
    expect(tabsOf(row, officer)).toEqual(["processing"]);
  });

  test("failed claims are both processing and needs review", () => {
    const row = toQueueRow(record({ status: "failed", error: "claim.adjudicate: core busy\nstack" }));
    expect(row.chip).toEqual({ kind: "failed", error: "claim.adjudicate: core busy" });
    expect(tabsOf(row, officer)).toEqual(["needs_review", "processing"]);
  });

  test("my claims, awaiting documents with the reminder date", () => {
    const letter = new Date("2026-12-15T10:00:00Z");
    const row = toQueueRow(
      record({ assignedTo: { id: officer.id, name: "Asha" }, workflowState: "awaiting_documents", officerActions: [{ action: "query", createdAt: letter }] }),
    );
    expect(tabsOf(row, officer)).toEqual(["mine", "awaiting"]);
    expect(row.chip.kind).toBe("awaiting_documents");
    expect(row.reminderDueAt).toBe("2026-12-22T10:00:00.000Z");
  });

  test("sign-off is for leads, and for the officer who made the rejection", () => {
    const row = toQueueRow(record({ workflowState: "pending_signoff", officerDecision: "reject", officerId: "someone" }));
    expect(row.chip).toEqual({ kind: "pending_signoff", reason: "rejection" });
    expect(tabsOf(row, lead)).toContain("signoff");
    expect(tabsOf(row, officer)).not.toContain("signoff");
    expect(tabsOf(row, { id: "someone", role: "officer" })).toContain("signoff");
  });

  test("decided claims carry their core status", () => {
    const decided = { decidedAt: new Date(), officerDecision: "approve" as const };
    const core = { status: "submitted", attempts: 1, referenceNumber: "R1", reconciledAt: new Date(), payablePaise: 100, corePayablePaise: 100 };
    expect(toQueueRow(record({ ...decided, coreSubmissions: [core] })).chip).toEqual({ kind: "core_confirmed", reference: "R1" });
    expect(toQueueRow(record({ ...decided, coreSubmissions: [{ ...core, corePayablePaise: 90 }] })).chip).toEqual({ kind: "core_mismatch" });
    expect(toQueueRow(record({ ...decided, coreSubmissions: [{ ...core, status: "pending", reconciledAt: null, attempts: 2 }] })).chip).toEqual({
      kind: "core_retrying",
      attempt: 2,
    });
    expect(tabsOf(toQueueRow(record(decided)), officer)).toEqual(["decided"]);
  });
});

describe("filters and params", () => {
  test("filters", () => {
    const row = toQueueRow(record({ totalBilledPaise: 1_00_000_00, network: false, fraudFlags: ["duplicate_bill"], assignedTo: { id: "u2", name: "B" } }));
    expect(matchesFilters(row, { kyc: true }, officer.id)).toBe(true);
    expect(matchesFilters(toQueueRow(record()), { kyc: true }, officer.id)).toBe(false);
    expect(matchesFilters(row, { network: "no", fraud: "duplicate_bill", plan: "SMART" }, officer.id)).toBe(true);
    expect(matchesFilters(row, { assignee: "me" }, officer.id)).toBe(false);
    expect(matchesFilters(row, { assignee: "u2" }, officer.id)).toBe(true);
    expect(matchesFilters(row, { assignee: "none" }, officer.id)).toBe(false);
    expect(matchesFilters(row, { q: "clm0" }, officer.id)).toBe(true);
    expect(matchesFilters(row, { q: "ramesh" }, officer.id)).toBe(true);
    expect(matchesFilters(row, { status: "failed" }, officer.id)).toBe(false);
  });

  test("params round-trip through the URL and drop unknown values", () => {
    const p = parseQueueParams({ tab: "decided", status: "failed", plan: "senior", pages: "hard", kyc: "1", sort: "billed", range: "7d", fraud: "nonsense" }, "officer");
    expect(p).toEqual({ tab: "decided", sort: "billed", range: "7d", filters: { status: "failed", plan: "SENIOR", hardPages: true, kyc: true } });
    expect(parseQueueParams(new URLSearchParams(queueSearch(p, "officer")), "officer")).toEqual(p);
    expect(parseQueueParams({}, "officer").tab).toBe("mine");
    expect(parseQueueParams({}, "team_lead").tab).toBe("needs_review");
    expect(queueSearch(parseQueueParams({}, "officer"), "officer")).toBe("");
  });

  test("decided today starts at midnight in India", () => {
    expect(decidedSince("today", new Date("2026-12-23T20:00:00Z")).toISOString()).toBe("2026-12-23T18:30:00.000Z");
    expect(decidedSince("today", new Date("2026-12-23T10:00:00Z")).toISOString()).toBe("2026-12-22T18:30:00.000Z");
    expect(decidedSince("7d", new Date("2026-12-23T10:00:00Z")).toISOString()).toBe("2026-12-16T18:30:00.000Z");
  });
});

// Uses the local Postgres from .env. Claims are never deleted (audit rows hang off them): at the end they are
// moved to source "test", which no officer queue shows, and the test users are deactivated.
describe.skipIf(!process.env.DATABASE_URL)("assignment (database)", () => {
  const run = crypto.randomUUID().slice(0, 8);
  const claimIds: string[] = [];
  const userIds: string[] = [];
  // Older than any real claim, so pick next reaches these first.
  let age = 0;

  let users = 0;
  async function makeUser(role: "officer" | "team_lead" = "officer") {
    const n = users++;
    const u = await db.user.create({ data: { email: `test-queue-${run}-${n}@example.test`, name: `Test ${n}`, role, passwordHash: "x" } });
    userIds.push(u.id);
    return { id: u.id, role };
  }

  async function makeClaim(data: Record<string, unknown> = {}) {
    const c = await db.claim.create({
      data: { externalId: `TEST-QUEUE-${run}-${claimIds.length}`, policyNumber: "STH2400074", status: "ready", receivedAt: new Date(Date.UTC(2000, 0, 1, 0, age++)), ...data },
    });
    claimIds.push(c.id);
    return c;
  }

  afterAll(async () => {
    await db.claim.updateMany({ where: { OR: [{ id: { in: claimIds } }, { assignedToId: { in: userIds } }] }, data: { assignedToId: null, assignedAt: null } });
    await db.claim.updateMany({ where: { id: { in: claimIds } }, data: { source: "test" } });
    await db.user.updateMany({ where: { id: { in: userIds } }, data: { active: false } });
  });

  test("two concurrent pick-next calls never get the same claim", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const first = await makeClaim();
    const [ra, rb] = await Promise.all([pickNext(a), pickNext(b)]);
    expect(ra.claim && rb.claim).toBeTruthy();
    expect(ra.claim!.id).not.toBe(rb.claim!.id);
    // The oldest claim went to exactly one of them.
    expect([ra.claim!.id, rb.claim!.id]).toContain(first.id);
    const rows = await db.claim.findMany({ where: { id: { in: [ra.claim!.id, rb.claim!.id] } }, select: { id: true, assignedToId: true } });
    expect(rows.find((r) => r.id === ra.claim!.id)?.assignedToId).toBe(a.id);
    expect(rows.find((r) => r.id === rb.claim!.id)?.assignedToId).toBe(b.id);
    const events = await db.auditEvent.findMany({ where: { claimId: first.id, type: "claim.assigned" } });
    expect(events).toHaveLength(1);
  });

  test("eight officers picking at once all get different claims", async () => {
    const users = await Promise.all(Array.from({ length: 8 }, () => makeUser()));
    for (let i = 0; i < 8; i++) await makeClaim();
    const results = await Promise.all(users.map((u) => pickNext(u)));
    const ids = results.map((r) => r.claim?.id).filter(Boolean);
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
  });

  test("pick next skips eval, processing, decided and already assigned claims", async () => {
    const u = await makeUser();
    const other = await makeUser();
    const skipped = [
      await makeClaim({ source: "eval" }),
      await makeClaim({ status: "processing" }),
      await makeClaim({ decidedAt: new Date() }),
      await makeClaim({ assignedToId: other.id }),
      await makeClaim({ workflowState: "awaiting_documents" }),
    ];
    const ok = await makeClaim();
    const res = await pickNext(u);
    expect(res.claim?.id).toBe(ok.id);
    expect(skipped.map((s) => s.id)).not.toContain(res.claim!.id);
  });

  test("assign to me: exactly one of two concurrent officers wins", async () => {
    const [a, b] = [await makeUser(), await makeUser()];
    const c = await makeClaim({ source: "upload" });
    const results = await Promise.allSettled([assignToSelf(a, c.id), assignToSelf(b, c.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(AssignError);
    expect(lost.reason.message).toMatch(/is already working on this claim/);
    // Never moves a claim that belongs to someone else.
    await expect(assignToSelf(await makeUser(), c.id)).rejects.toThrow(/already working/);
  });

  test("eval claims are invisible to assignment and to the queue", async () => {
    const u = await makeUser();
    const hidden = await makeClaim({ source: "eval", status: "ready" });
    await expect(assignToSelf(u, hidden.id)).rejects.toThrow("Claim not found.");
    const queue = await loadQueue(u, parseQueueParams({ tab: "unassigned", q: hidden.externalId }, "officer"));
    expect(queue.rows).toHaveLength(0);
  });

  test("leads reassign, and audit records who lost the claim", async () => {
    const leadUser = await makeUser("team_lead");
    const [a, b] = [await makeUser(), await makeUser()];
    const c = await makeClaim({ assignedToId: a.id });
    const decided = await makeClaim({ decidedAt: new Date() });
    const res = await reassignClaims(leadUser, [c.id, decided.id], b.id);
    expect(res.assigned).toEqual([c.id]);
    expect(res.skipped).toEqual([{ id: decided.id, externalId: decided.externalId, reason: "already decided" }]);
    const ev = await db.auditEvent.findFirst({ where: { claimId: c.id, type: "claim.assigned" }, orderBy: { createdAt: "desc" } });
    expect(ev?.payload).toEqual({ from: a.id, to: b.id, mode: "lead" });
    await expect(reassignClaims(leadUser, [c.id], "no-such-user")).rejects.toThrow(/can't take claims/);
  });
});

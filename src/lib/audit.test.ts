import { describe, expect, test } from "bun:test";
import { audit, verifyAuditChain } from "@/lib/audit";
import { db } from "@/lib/db";

// Uses the local Postgres from .env. Audit rows cannot be deleted, so the TEST-AUDIT- claims stay.
const newClaim = () => db.claim.create({ data: { externalId: `TEST-AUDIT-${crypto.randomUUID()}`, policyNumber: "STH2400074" } });

class Rollback extends Error {}

// Prisma queries are lazy thenables; expect().rejects needs a real promise.
const run = (query: PromiseLike<unknown>) => Promise.resolve(query);

describe.skipIf(!process.env.DATABASE_URL)("audit trail", () => {
  test("concurrent writers produce one unbroken chain", async () => {
    const claim = await newClaim();
    await Promise.all(Array.from({ length: 20 }, (_, i) => audit(claim.id, "system", "test.event", { i, note: "पृष्ठ ३ | x" })));
    const rows = await db.auditEvent.findMany({ where: { claimId: claim.id }, orderBy: { seq: "asc" } });
    expect(rows).toHaveLength(20);
    expect(rows.every((r) => r.hash && r.prevHash)).toBe(true);

    const report = await verifyAuditChain();
    expect(report.problems).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.head?.seq).toBeGreaterThanOrEqual(rows.at(-1)!.seq);
  });

  test("the database rejects UPDATE, DELETE and TRUNCATE on AuditEvent", async () => {
    const claim = await newClaim();
    await audit(claim.id, "system", "test.event");
    await expect(run(db.$executeRaw`UPDATE "AuditEvent" SET "type" = 'forged' WHERE "claimId" = ${claim.id}`)).rejects.toThrow(/append-only/);
    await expect(run(db.$executeRaw`DELETE FROM "AuditEvent" WHERE "claimId" = ${claim.id}`)).rejects.toThrow(/append-only/);
    await expect(run(db.$executeRawUnsafe(`TRUNCATE "AuditEvent"`))).rejects.toThrow(/append-only/);
    await expect(run(db.auditEvent.updateMany({ where: { claimId: claim.id }, data: { type: "forged" } }))).rejects.toThrow();
  });

  test("a claim with audit events or officer actions cannot be deleted", async () => {
    const audited = await newClaim();
    await audit(audited.id, "system", "test.event");
    await expect(run(db.claim.delete({ where: { id: audited.id } }))).rejects.toThrow();
    expect(await db.auditEvent.count({ where: { claimId: audited.id } })).toBe(1);

    const acted = await newClaim();
    await db.officerAction.create({ data: { claimId: acted.id, officerId: "officer-1", action: "override" } });
    await expect(run(db.claim.delete({ where: { id: acted.id } }))).rejects.toThrow();
  });

  test("the verifier detects a row altered by someone who bypassed the trigger", async () => {
    const claim = await newClaim();
    await audit(claim.id, "system", "claim.adjudicated", { payablePaise: 100_000 });
    await audit(claim.id, "system", "test.after");
    const target = await db.auditEvent.findFirstOrThrow({ where: { claimId: claim.id, type: "claim.adjudicated" } });

    let report: Awaited<ReturnType<typeof verifyAuditChain>> | undefined;
    // The tamper happens inside a transaction that is rolled back, so the shared chain stays intact.
    await db
      .$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "AuditEvent" DISABLE TRIGGER audit_event_no_update_delete`);
        await tx.$executeRaw`UPDATE "AuditEvent" SET "payload" = '{"payablePaise": 900000}'::jsonb WHERE "id" = ${target.id}`;
        report = await verifyAuditChain({ client: tx });
        throw new Rollback();
      })
      .catch((err) => {
        if (!(err instanceof Rollback)) throw err;
      });

    expect(report?.ok).toBe(false);
    expect(report?.problems).toContainEqual({ seq: target.seq, id: target.id, problem: "hash does not match row contents" });
    expect((await verifyAuditChain()).ok).toBe(true);
  });

  test("an exported anchor catches a rewritten head", async () => {
    const claim = await newClaim();
    await audit(claim.id, "system", "test.event");
    const { head } = await verifyAuditChain();
    expect(head).not.toBeNull();
    expect((await verifyAuditChain({ anchor: head! })).ok).toBe(true);
    const forged = await verifyAuditChain({ anchor: { seq: head!.seq, hash: "0".repeat(64) } });
    expect(forged.problems.map((p) => p.problem)).toEqual(["hash differs from the exported anchor"]);
  });
});

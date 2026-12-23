import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { db } from "@/lib/db";
import {
  enqueue,
  enqueueMany,
  JOB_MAX_DURATION_MS,
  LOCK_MS,
  PermanentJobError,
  registeredHandler,
  registerHandler,
  runInline,
  runJob,
  sweep,
  type GiveUpContext,
  type JobContext,
  type JobKind,
} from "@/lib/queue";

// Uses the local Postgres from .env. With QSTASH_TOKEN unset, dispatch is an in-process timer.
// No pipeline module is imported, so these kinds run only the handlers registered below.
const KIND: JobKind = "core.reconcile";
const saved = registeredHandler(KIND);
const createdJobs: string[] = [];

let calls: JobContext[] = [];
let gaveUp: GiveUpContext[] = [];
let behaviour: (ctx: JobContext) => Promise<void> = async () => {};
let hook: ((ctx: GiveUpContext) => Promise<void>) | undefined;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const never = () => new Promise<void>(() => {});
const jobRow = (id: string) => db.job.findUniqueOrThrow({ where: { id } });
const expireLock = (id: string) => db.job.update({ where: { id }, data: { lockedUntil: new Date(Date.now() - 1_000) } });

async function newJob(opts: { maxAttempts?: number; claimId?: string } = {}) {
  // Created with a future runAfter so the in-process dispatch timer cannot run it behind the test's back.
  const job = await db.job.create({ data: { kind: KIND, maxAttempts: opts.maxAttempts ?? 4, claimId: opts.claimId ?? null, runAfter: new Date(Date.now() + 3_600_000) } });
  createdJobs.push(job.id);
  await db.job.update({ where: { id: job.id }, data: { runAfter: new Date(Date.now() - 1) } });
  return job.id;
}

beforeAll(() => {
  registerHandler(
    KIND,
    async (ctx) => {
      calls.push(ctx);
      await behaviour(ctx);
    },
    {
      onGiveUp: async (ctx) => {
        if (hook) return hook(ctx);
        gaveUp.push(ctx);
      },
    },
  );
});

afterEach(() => {
  calls = [];
  gaveUp = [];
  behaviour = async () => {};
  hook = undefined;
});

afterAll(async () => {
  if (saved) registerHandler(KIND, saved.handler, saved.options);
  await db.job.deleteMany({ where: { id: { in: createdJobs } } });
});

test("the job lock outlives the route's maxDuration", () => {
  const route = readFileSync(new URL("../../app/api/jobs/run/route.ts", import.meta.url), "utf8");
  const maxDuration = Number(/export const maxDuration = (\d+)/.exec(route)?.[1]);
  expect(maxDuration * 1000).toBe(JOB_MAX_DURATION_MS);
  expect(LOCK_MS).toBeGreaterThan(JOB_MAX_DURATION_MS);
});

describe.skipIf(!process.env.DATABASE_URL)("queue", () => {
  test("a run killed every time is reclaimed only up to maxAttempts, then given up once", async () => {
    behaviour = never; // the platform kills the function: no catch, no status update
    const id = await newJob({ maxAttempts: 3 });

    for (let i = 1; i <= 3; i++) {
      void runJob(id);
      await sleep(50);
      expect(calls).toHaveLength(i);
      expect(await runJob(id)).toBe("skipped"); // lock still held: a live run is never claimed twice
      await expireLock(id);
    }

    // Lock expired with attempts spent: the next delivery takes the give-up path, not the handler.
    expect(await runJob(id)).toBe("ran");
    expect(calls).toHaveLength(3);
    expect(gaveUp).toHaveLength(1);
    expect(gaveUp[0]).toMatchObject({ jobId: id, reason: "attempts_exhausted", attempt: 3 });
    const row = await jobRow(id);
    expect(row).toMatchObject({ status: "dead", attempts: 3 });

    await expireLock(id).catch(() => {});
    expect(await runJob(id)).toBe("skipped");
    expect(await sweep()).toBeGreaterThanOrEqual(0);
    expect(calls).toHaveLength(3);
    expect(gaveUp).toHaveLength(1);
  });

  test("the sweep reaps an exhausted job instead of re-dispatching it", async () => {
    behaviour = never;
    const id = await newJob({ maxAttempts: 1 });
    void runJob(id);
    await sleep(50);
    await expireLock(id);

    await sweep();
    await sleep(50);
    expect(calls).toHaveLength(1);
    expect(gaveUp.map((g) => g.jobId)).toEqual([id]);
    expect((await jobRow(id)).status).toBe("dead");
  });

  test("a PermanentJobError gives up on the first attempt", async () => {
    behaviour = async () => {
      throw new PermanentJobError("policy not found");
    };
    const id = await newJob({ maxAttempts: 4 });
    expect(await runJob(id)).toBe("ran");
    expect(calls).toHaveLength(1);
    expect(gaveUp).toHaveLength(1);
    expect(gaveUp[0]).toMatchObject({ reason: "permanent", error: "PermanentJobError: policy not found" });
    expect(await jobRow(id)).toMatchObject({ status: "dead", attempts: 1, maxAttempts: 1 });
  });

  test("any error with retryable === false is permanent too", async () => {
    behaviour = async () => {
      throw Object.assign(new Error("refused"), { retryable: false });
    };
    const id = await newJob();
    await runJob(id);
    expect(gaveUp.map((g) => g.reason)).toEqual(["permanent"]);
    expect((await jobRow(id)).status).toBe("dead");
  });

  test("a retryable failure is re-queued with backoff and a redacted error, no stack", async () => {
    behaviour = async () => {
      throw new Error("core said 1234 5678 9012 in <soap:Envelope><Name>Asha</Name></soap:Envelope>");
    };
    const id = await newJob({ maxAttempts: 2 });
    await runJob(id);
    const row = await jobRow(id);
    expect(row.status).toBe("queued");
    expect(row.runAfter.getTime()).toBeGreaterThan(Date.now());
    expect(row.lastError).toBe("Error: core said XXXXXXXX9012 in [markup removed]");
    expect(gaveUp).toHaveLength(0);

    await db.job.update({ where: { id }, data: { runAfter: new Date(Date.now() - 1) } });
    await runJob(id);
    expect(calls).toHaveLength(2);
    expect(gaveUp.map((g) => g.reason)).toEqual(["attempts_exhausted"]);
    expect((await jobRow(id)).status).toBe("dead");
  });

  test("a failing give-up hook leaves the job for the sweep and never re-runs the handler", async () => {
    behaviour = async () => {
      throw new PermanentJobError("bad input");
    };
    let hookCalls = 0;
    hook = async () => {
      hookCalls++;
      if (hookCalls === 1) throw new Error("database unavailable");
    };
    const id = await newJob({ maxAttempts: 4 });
    await runJob(id);
    let row = await jobRow(id);
    expect(row.status).toBe("queued");
    expect(row.lastError).toContain("give-up hook failed");

    await db.job.update({ where: { id }, data: { runAfter: new Date(Date.now() - 60_000) } });
    await sweep();
    row = await jobRow(id);
    expect(row.status).toBe("dead");
    expect(hookCalls).toBe(2);
    expect(calls).toHaveLength(1);
  });

  test("without a hook the claim is marked failed and audited without a stack", async () => {
    const claim = await db.claim.create({ data: { externalId: `TEST-QUEUE-${crypto.randomUUID()}`, policyNumber: "STH2400074" } });
    const original = registeredHandler(KIND)!;
    registerHandler(KIND, async () => {
      throw new PermanentJobError("no such policy");
    });
    try {
      const id = await newJob({ claimId: claim.id });
      await runJob(id);
    } finally {
      registerHandler(KIND, original.handler, original.options);
    }
    const after = await db.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after).toMatchObject({ status: "failed", error: `${KIND}: PermanentJobError: no such policy` });
    const event = await db.auditEvent.findFirstOrThrow({ where: { claimId: claim.id, type: "job.dead" } });
    expect(event.payload).toEqual({ kind: KIND, reason: "permanent", error: "PermanentJobError: no such policy" });
    expect(JSON.stringify(event.payload)).not.toContain("at ");
  });

  test("enqueueMany creates every job in one call, in both call shapes", async () => {
    behaviour = never;
    const a = await enqueueMany(KIND, [{ payload: { n: 1 }, delayMs: 3_600_000 }, { payload: { n: 2 }, delayMs: 3_600_000 }]);
    const b = await enqueueMany([{ kind: KIND, payload: { n: 3 }, delayMs: 3_600_000, maxAttempts: 2 }]);
    createdJobs.push(...a.map((j) => j.id), ...b.map((j) => j.id));
    expect(a.map((j) => j.payload)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(b[0]).toMatchObject({ kind: KIND, maxAttempts: 2, status: "queued" });
    expect(await enqueueMany(KIND, [])).toEqual([]);
  });

  test("runInline runs each job once even when its queued delivery also fires", async () => {
    behaviour = async () => sleep(20);
    const jobs = await enqueueMany(KIND, Array.from({ length: 5 }, (_, n) => ({ payload: { n } })));
    createdJobs.push(...jobs.map((j) => j.id));
    const results = await runInline(jobs.map((j) => j.id), { concurrency: 2 });
    await sleep(100);

    expect(results.every((r) => r === "ran" || r === "skipped")).toBe(true);
    const perJob = new Map<string, number>();
    for (const c of calls) perJob.set(c.jobId, (perJob.get(c.jobId) ?? 0) + 1);
    expect([...perJob.values()]).toEqual([1, 1, 1, 1, 1]);
    const rows = await db.job.findMany({ where: { id: { in: jobs.map((j) => j.id) } } });
    expect(rows.every((r) => r.status === "succeeded" && r.attempts === 1)).toBe(true);
  });

  test("enqueue keeps its old signature", async () => {
    const job = await enqueue(KIND, { payload: { x: 1 }, delayMs: 3_600_000 });
    createdJobs.push(job.id);
    expect(job).toMatchObject({ kind: KIND, maxAttempts: 4, status: "queued" });
  });
});

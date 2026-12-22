import { Client } from "@upstash/qstash";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

export type JobKind = "claim.ingest" | "page.extract" | "claim.adjudicate" | "core.push" | "core.reconcile";

export type JobContext = { jobId: string; claimId: string | null; attempt: number; payload: Record<string, unknown> };
export type JobHandler = (ctx: JobContext) => Promise<void>;

const LOCK_MS = 5 * 60_000;
const handlers = new Map<JobKind, JobHandler>();

export function registerHandler(kind: JobKind, handler: JobHandler) {
  handlers.set(kind, handler);
}

const qstash = process.env.QSTASH_TOKEN ? new Client({ token: process.env.QSTASH_TOKEN }) : null;

export async function enqueue(
  kind: JobKind,
  opts: { claimId?: string; payload?: Prisma.InputJsonValue; delayMs?: number; maxAttempts?: number } = {},
) {
  const job = await db.job.create({
    data: {
      kind,
      claimId: opts.claimId ?? null,
      payload: opts.payload ?? {},
      maxAttempts: opts.maxAttempts ?? 4,
      runAfter: new Date(Date.now() + (opts.delayMs ?? 0)),
    },
  });
  await dispatch(job.id, opts.delayMs ?? 0);
  return job;
}

// QStash only carries the job id; Postgres holds state, attempts and errors.
export async function dispatch(jobId: string, delayMs = 0) {
  if (qstash) {
    await qstash.publishJSON({
      url: `${process.env.APP_BASE_URL}/api/jobs/run`,
      body: { jobId },
      delay: Math.ceil(delayMs / 1000),
      retries: 3,
    });
    return;
  }
  setTimeout(() => {
    runJob(jobId).catch((err) => console.error(`[queue] job ${jobId} crashed`, err));
  }, delayMs);
}

const backoffMs = (attempt: number) => Math.min(60_000, 2_000 * 2 ** (attempt - 1));

export async function runJob(jobId: string): Promise<"ran" | "skipped"> {
  const now = new Date();
  const claimed = await db.job.updateMany({
    where: {
      id: jobId,
      runAfter: { lte: now },
      OR: [{ status: "queued" }, { status: "running", lockedUntil: { lt: now } }],
    },
    data: { status: "running", attempts: { increment: 1 }, lockedUntil: new Date(Date.now() + LOCK_MS), startedAt: now },
  });
  if (claimed.count === 0) return "skipped";

  const job = await db.job.findUniqueOrThrow({ where: { id: jobId } });
  const handler = handlers.get(job.kind as JobKind);
  try {
    if (!handler) throw new Error(`no handler registered for ${job.kind}`);
    await handler({
      jobId,
      claimId: job.claimId,
      attempt: job.attempts,
      payload: (job.payload ?? {}) as Record<string, unknown>,
    });
    await db.job.update({ where: { id: jobId }, data: { status: "succeeded", finishedAt: new Date(), lockedUntil: null } });
  } catch (err) {
    const message = err instanceof Error ? `${err.message}\n${err.stack ?? ""}`.slice(0, 4000) : String(err);
    const dead = job.attempts >= job.maxAttempts;
    const delay = backoffMs(job.attempts);
    await db.job.update({
      where: { id: jobId },
      data: {
        status: dead ? "dead" : "queued",
        lastError: message,
        lockedUntil: null,
        runAfter: new Date(Date.now() + delay),
        finishedAt: dead ? new Date() : null,
      },
    });
    if (dead) {
      await onDeadJob(job.kind as JobKind, job.claimId, message);
    } else {
      await dispatch(jobId, delay);
    }
  }
  return "ran";
}

async function onDeadJob(kind: JobKind, claimId: string | null, message: string) {
  if (!claimId) return;
  await db.claim.update({ where: { id: claimId }, data: { status: "failed", error: `${kind}: ${message.split("\n")[0]}` } });
  await db.auditEvent.create({ data: { claimId, actor: "system", type: "job.dead", payload: { kind, message } } });
}

// Re-dispatch work whose delivery was lost (cron safety net).
export async function sweep(limit = 50) {
  const now = new Date();
  const stuck = await db.job.findMany({
    where: {
      OR: [
        { status: "queued", runAfter: { lt: new Date(now.getTime() - 30_000) } },
        { status: "running", lockedUntil: { lt: now } },
      ],
    },
    take: limit,
    orderBy: { runAfter: "asc" },
  });
  for (const job of stuck) await dispatch(job.id);
  return stuck.length;
}

import { Client } from "@upstash/qstash";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { safeErrorText } from "@/lib/redact";
import type { Job, Prisma } from "@/generated/prisma/client";

export type JobKind = "claim.ingest" | "page.extract" | "claim.adjudicate" | "core.push" | "core.reconcile";

export type JobContext = {
  jobId: string;
  claimId: string | null;
  attempt: number;
  maxAttempts: number;
  payload: Record<string, unknown>;
};
export type JobHandler = (ctx: JobContext) => Promise<void>;

export type GiveUpReason = "attempts_exhausted" | "permanent";
export type GiveUpContext = JobContext & { kind: JobKind; reason: GiveUpReason; error: string };
export type HandlerOptions = {
  // Runs once when the job will not be retried again. Without it the claim is marked failed.
  onGiveUp?: (ctx: GiveUpContext) => Promise<void>;
};

// Throw this (or any error with `retryable === false`) to skip the remaining attempts.
export class PermanentJobError extends Error {
  readonly retryable = false;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PermanentJobError";
  }
}

// Must match `maxDuration` in src/app/api/jobs/run/route.ts. The lock outlives the platform limit,
// so a run that is still alive is never claimed a second time.
export const JOB_MAX_DURATION_MS = 300_000;
export const LOCK_MS = JOB_MAX_DURATION_MS + 30_000;
// After a failed give-up hook the job waits this long before the sweep reaps it again.
const GIVE_UP_RETRY_MS = 60_000;
const STALE_QUEUED_MS = 30_000;
const QSTASH_BATCH_SIZE = 100;

type Registered = { handler: JobHandler; options: HandlerOptions };
const handlers = new Map<JobKind, Registered>();

export function registerHandler(kind: JobKind, handler: JobHandler, options: HandlerOptions = {}) {
  handlers.set(kind, { handler, options });
}

export function registeredHandler(kind: JobKind): { handler: JobHandler; options: HandlerOptions } | undefined {
  return handlers.get(kind);
}

const qstash = process.env.QSTASH_TOKEN ? new Client({ token: process.env.QSTASH_TOKEN }) : null;

export type EnqueueOptions = { claimId?: string; payload?: Prisma.InputJsonValue; delayMs?: number; maxAttempts?: number };
export type EnqueueManyItem = EnqueueOptions & { kind: JobKind };

const jobData = (kind: JobKind, opts: EnqueueOptions) => ({
  kind,
  claimId: opts.claimId ?? null,
  payload: opts.payload ?? {},
  maxAttempts: opts.maxAttempts ?? 4,
  runAfter: new Date(Date.now() + (opts.delayMs ?? 0)),
});

export async function enqueue(kind: JobKind, opts: EnqueueOptions = {}) {
  const job = await db.job.create({ data: jobData(kind, opts) });
  await dispatch(job.id, opts.delayMs ?? 0, kind);
  return job;
}

// One insert and one batched publish for a fan-out, instead of a round trip per job.
export async function enqueueMany(kind: JobKind, items: EnqueueOptions[]): Promise<Job[]>;
export async function enqueueMany(items: EnqueueManyItem[]): Promise<Job[]>;
export async function enqueueMany(a: JobKind | EnqueueManyItem[], b: EnqueueOptions[] = []): Promise<Job[]> {
  const items: EnqueueManyItem[] = typeof a === "string" ? b.map((opts) => ({ ...opts, kind: a })) : a;
  if (items.length === 0) return [];
  const jobs = await db.job.createManyAndReturn({ data: items.map(({ kind, ...opts }) => jobData(kind, opts)) });
  const delayById = new Map(jobs.map((job) => [job.id, Math.max(0, job.runAfter.getTime() - Date.now())]));
  await dispatchMany(jobs.map((job) => ({ jobId: job.id, delayMs: delayById.get(job.id) ?? 0, kind: job.kind as JobKind })));
  return jobs;
}

// Page jobs are the ones that call the model; QStash caps how many run at once across all claims.
function flowControlFor(kind: JobKind | undefined) {
  if (kind !== "page.extract") return undefined;
  const parallelism = Number(process.env.QSTASH_LLM_PARALLELISM ?? 8);
  return Number.isFinite(parallelism) && parallelism > 0 ? { key: "llm", parallelism } : undefined;
}

const publishRequest = (jobId: string, delayMs: number, kind?: JobKind) => {
  const flowControl = flowControlFor(kind);
  return {
    url: `${process.env.APP_BASE_URL}/api/jobs/run`,
    body: { jobId },
    delay: Math.ceil(delayMs / 1000),
    retries: 3,
    ...(flowControl ? { flowControl } : {}),
  };
};

function runLater(jobId: string, delayMs: number) {
  setTimeout(() => {
    runJob(jobId).catch((err) => console.error(`[queue] job ${jobId} crashed: ${safeErrorText(err)}`));
  }, delayMs);
}

// QStash only carries the job id; Postgres holds state, attempts and errors.
export async function dispatch(jobId: string, delayMs = 0, kind?: JobKind) {
  if (qstash) {
    await qstash.publishJSON(publishRequest(jobId, delayMs, kind));
    return;
  }
  runLater(jobId, delayMs);
}

export async function dispatchMany(items: { jobId: string; delayMs?: number; kind?: JobKind }[]) {
  if (!qstash) {
    for (const item of items) runLater(item.jobId, item.delayMs ?? 0);
    return;
  }
  for (let i = 0; i < items.length; i += QSTASH_BATCH_SIZE) {
    await qstash.batchJSON(items.slice(i, i + QSTASH_BATCH_SIZE).map((item) => publishRequest(item.jobId, item.delayMs ?? 0, item.kind)));
  }
}

const backoffMs = (attempt: number) => Math.min(60_000, 2_000 * 2 ** (attempt - 1));

const isPermanent = (err: unknown) =>
  err instanceof PermanentJobError || (typeof err === "object" && err !== null && (err as { retryable?: unknown }).retryable === false);

const claimableNow = (jobId: string, now: Date): Prisma.JobWhereInput => ({
  id: jobId,
  runAfter: { lte: now },
  OR: [{ status: "queued" }, { status: "running", lockedUntil: { lt: now } }],
});

export async function runJob(jobId: string): Promise<"ran" | "skipped"> {
  const now = new Date();
  // The attempts cap is part of the claim, so a run the platform killed (where no catch ran)
  // cannot be picked up again once its attempts are spent.
  const claimed = await db.job.updateMany({
    where: { ...claimableNow(jobId, now), attempts: { lt: db.job.fields.maxAttempts } },
    data: { status: "running", attempts: { increment: 1 }, lockedUntil: new Date(now.getTime() + LOCK_MS), startedAt: now },
  });
  if (claimed.count === 0) return (await reapExhausted(jobId, now)) ? "ran" : "skipped";

  const job = await db.job.findUniqueOrThrow({ where: { id: jobId } });
  const registered = handlers.get(job.kind as JobKind);
  try {
    if (!registered) throw new PermanentJobError(`no handler registered for ${job.kind}`);
    await registered.handler(contextOf(job));
    await db.job.update({ where: { id: jobId }, data: { status: "succeeded", finishedAt: new Date(), lockedUntil: null } });
  } catch (err) {
    const error = safeErrorText(err);
    if (isPermanent(err)) {
      await giveUp(job, "permanent", error);
    } else if (job.attempts >= job.maxAttempts) {
      await giveUp(job, "attempts_exhausted", error);
    } else {
      const delay = backoffMs(job.attempts);
      await db.job.update({
        where: { id: jobId },
        data: { status: "queued", lastError: error, lockedUntil: null, runAfter: new Date(Date.now() + delay) },
      });
      await dispatch(jobId, delay, job.kind as JobKind);
    }
  }
  return "ran";
}

// Takes the give-up path for a job whose attempts are spent but that never reached it,
// typically because the function was killed mid-run and the lock expired.
async function reapExhausted(jobId: string, now: Date): Promise<boolean> {
  const taken = await db.job.updateMany({
    where: { ...claimableNow(jobId, now), attempts: { gte: db.job.fields.maxAttempts } },
    data: { status: "running", lockedUntil: new Date(now.getTime() + LOCK_MS) },
  });
  if (taken.count === 0) return false;
  const job = await db.job.findUniqueOrThrow({ where: { id: jobId } });
  await giveUp(job, "attempts_exhausted", job.lastError ?? "run did not finish before its lock expired (killed or timed out)");
  return true;
}

// The caller holds the job's lock.
async function giveUp(job: Job, reason: GiveUpReason, error: string) {
  const kind = job.kind as JobKind;
  // Lowering maxAttempts to the attempts used makes a permanent failure look exhausted, so if this
  // process dies before the hook finishes, the sweep reaps it instead of running the handler again.
  await db.job.update({ where: { id: job.id }, data: { lastError: error, maxAttempts: Math.min(job.maxAttempts, job.attempts) } });
  const ctx: GiveUpContext = { ...contextOf(job), kind, reason, error };
  try {
    const hook = handlers.get(kind)?.options.onGiveUp ?? defaultGiveUp;
    await hook(ctx);
    await db.job.update({ where: { id: job.id }, data: { status: "dead", lockedUntil: null, finishedAt: new Date() } });
  } catch (hookErr) {
    const hookError = safeErrorText(hookErr);
    console.error(`[queue] give-up hook for ${kind} job ${job.id} failed: ${hookError}`);
    await db.job.update({
      where: { id: job.id },
      data: {
        status: "queued",
        lockedUntil: null,
        runAfter: new Date(Date.now() + GIVE_UP_RETRY_MS),
        lastError: `${error} | give-up hook failed: ${hookError}`.slice(0, 1000),
      },
    });
  }
}

async function defaultGiveUp({ kind, claimId, reason, error }: GiveUpContext) {
  if (!claimId) return;
  await db.claim.update({ where: { id: claimId }, data: { status: "failed", error: `${kind}: ${error}` } });
  await audit(claimId, "system", "job.dead", { kind, reason, error });
}

function contextOf(job: Job): JobContext {
  return {
    jobId: job.id,
    claimId: job.claimId,
    attempt: job.attempts,
    maxAttempts: job.maxAttempts,
    payload: (job.payload ?? {}) as Record<string, unknown>,
  };
}

export type InlineResult = "ran" | "skipped" | "error";

// Runs already-enqueued jobs in this invocation. Their queued delivery then finds the job claimed
// or finished and skips, so durability does not depend on this call completing.
export async function runInline(jobIds: string[], opts: { concurrency?: number } = {}): Promise<InlineResult[]> {
  const concurrency = Math.max(1, opts.concurrency ?? 6);
  const results: InlineResult[] = new Array(jobIds.length);
  let next = 0;
  const worker = async () => {
    while (next < jobIds.length) {
      const i = next++;
      try {
        results[i] = await runJob(jobIds[i]);
      } catch (err) {
        console.error(`[queue] inline run of job ${jobIds[i]} crashed: ${safeErrorText(err)}`);
        results[i] = "error";
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobIds.length) }, worker));
  return results;
}

// Safety net for lost deliveries: re-dispatches stale queued jobs and runs whose lock expired.
// Jobs with no attempts left are not re-dispatched; their give-up path runs here directly.
export async function sweep(limit = 50) {
  const now = new Date();
  const stuck = await db.job.findMany({
    where: {
      OR: [
        { status: "queued", runAfter: { lt: new Date(now.getTime() - STALE_QUEUED_MS) } },
        { status: "running", lockedUntil: { lt: now } },
      ],
    },
    select: { id: true, kind: true, attempts: true, maxAttempts: true },
    take: limit,
    orderBy: { runAfter: "asc" },
  });
  const exhausted = stuck.filter((job) => job.attempts >= job.maxAttempts);
  const retry = stuck.filter((job) => job.attempts < job.maxAttempts);
  await dispatchMany(retry.map((job) => ({ jobId: job.id, kind: job.kind as JobKind })));
  for (const job of exhausted) {
    await reapExhausted(job.id, new Date()).catch((err) => console.error(`[queue] reaping job ${job.id} failed: ${safeErrorText(err)}`));
  }
  return stuck.length;
}

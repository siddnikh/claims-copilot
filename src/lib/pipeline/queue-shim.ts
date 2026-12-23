import { enqueue, runJob, type JobKind } from "@/lib/queue";
import type { Prisma } from "@/generated/prisma/client";

// Same names and shapes as the batched enqueueMany/runInline planned for @/lib/queue. Once those exist,
// import them from there and delete this file.
export type NewJob = { kind: JobKind; claimId?: string; payload?: Prisma.InputJsonValue; delayMs?: number; maxAttempts?: number };

export async function enqueueMany(jobs: NewJob[]) {
  return Promise.all(jobs.map(({ kind, ...opts }) => enqueue(kind, opts)));
}

// Runs jobs in this invocation; the conditional claim in runJob turns the queued delivery into a no-op.
export async function runInline(jobIds: string[], concurrency = 8) {
  const queue = [...jobIds];
  const worker = async () => {
    for (let id = queue.shift(); id; id = queue.shift()) {
      await runJob(id).catch((err) => console.error(`[pipeline] inline job ${id} crashed`, err));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobIds.length) }, worker));
}

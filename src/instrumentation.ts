export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.QSTASH_TOKEN || process.env.NEXT_PHASE === "phase-production-build") return;
  const { startLocalSweep } = await import("@/lib/queue/local-sweep");
  if (startLocalSweep()) console.info("[queue] QSTASH_TOKEN is unset: sweeping stuck jobs in-process every 30 s");
}

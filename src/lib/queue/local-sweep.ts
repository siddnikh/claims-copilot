import { sweep } from "@/lib/queue";
import { safeErrorText } from "@/lib/redact";
import "@/lib/pipeline";

export const LOCAL_SWEEP_INTERVAL_MS = 30_000;

const state = globalThis as unknown as { claimsLocalSweep?: ReturnType<typeof setInterval> };

// Without QStash, retries are in-memory timers, so a restart would strand queued and running jobs.
export function startLocalSweep(intervalMs = LOCAL_SWEEP_INTERVAL_MS) {
  if (state.claimsLocalSweep) return false;
  const tick = () => {
    sweep().catch((err) => console.error(`[queue] local sweep failed: ${safeErrorText(err)}`));
  };
  state.claimsLocalSweep = setInterval(tick, intervalMs);
  state.claimsLocalSweep.unref?.();
  tick();
  return true;
}

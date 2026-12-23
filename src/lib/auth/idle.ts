// Idle lock (UX spec 5.2): warn at 28 minutes without input, sign out at 30.
export const IDLE_WARN_MS = 28 * 60_000;
export const IDLE_LOCK_MS = 30 * 60_000;
// The server allows a little more than the client so a heartbeat in flight never races the lock.
export const SERVER_IDLE_MS = 32 * 60_000;
export const ABSOLUTE_SESSION_MS = 9 * 3_600_000;
// How often activity is reported to the server at most.
export const HEARTBEAT_MS = 60_000;

export type IdleStage = { stage: "active" } | { stage: "warning"; remainingMs: number } | { stage: "locked" };

export function idleStage(lastInputAt: number, now: number): IdleStage {
  const idle = now - lastInputAt;
  if (idle >= IDLE_LOCK_MS) return { stage: "locked" };
  if (idle >= IDLE_WARN_MS) return { stage: "warning", remainingMs: IDLE_LOCK_MS - idle };
  return { stage: "active" };
}

// Report activity when there was input since the last report and the last report is old enough.
export function shouldHeartbeat(lastInputAt: number, lastHeartbeatAt: number, now: number): boolean {
  return lastInputAt > lastHeartbeatAt && now - lastHeartbeatAt >= HEARTBEAT_MS;
}

export type SessionTimes = { authAt: number; lastActiveAt: number };

export type SessionState = "active" | "idle" | "expired";

// Times in milliseconds since epoch.
export function sessionState(s: SessionTimes, now: number): SessionState {
  if (now - s.authAt >= ABSOLUTE_SESSION_MS) return "expired";
  if (now - s.lastActiveAt >= SERVER_IDLE_MS) return "idle";
  return "active";
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

import { describe, expect, test } from "bun:test";
import { ABSOLUTE_SESSION_MS, formatCountdown, HEARTBEAT_MS, IDLE_LOCK_MS, IDLE_WARN_MS, idleStage, SERVER_IDLE_MS, sessionState, shouldHeartbeat } from "@/lib/auth/idle";

const MIN = 60_000;
const t0 = Date.UTC(2026, 11, 23, 4, 30);

describe("idleStage", () => {
  test("active until 28 minutes without input", () => {
    expect(idleStage(t0, t0)).toEqual({ stage: "active" });
    expect(idleStage(t0, t0 + 27 * MIN + 59_999)).toEqual({ stage: "active" });
  });

  test("warns from 28 minutes with the time left until the lock", () => {
    expect(idleStage(t0, t0 + IDLE_WARN_MS)).toEqual({ stage: "warning", remainingMs: 2 * MIN });
    expect(idleStage(t0, t0 + 29 * MIN + 30_000)).toEqual({ stage: "warning", remainingMs: 30_000 });
  });

  test("locks at 30 minutes", () => {
    expect(idleStage(t0, t0 + IDLE_LOCK_MS)).toEqual({ stage: "locked" });
    expect(idleStage(t0, t0 + 3 * 3_600_000)).toEqual({ stage: "locked" });
  });

  test("input resets the clock", () => {
    const input = t0 + 20 * MIN;
    expect(idleStage(input, t0 + 45 * MIN)).toEqual({ stage: "active" });
  });
});

describe("shouldHeartbeat", () => {
  test("only after new input, at most once a minute", () => {
    expect(shouldHeartbeat(t0 + 10, t0, t0 + 30_000)).toBe(false);
    expect(shouldHeartbeat(t0 + 10, t0, t0 + HEARTBEAT_MS)).toBe(true);
    expect(shouldHeartbeat(t0, t0, t0 + 5 * MIN)).toBe(false);
  });
});

describe("sessionState (server side)", () => {
  test("active within limits", () => {
    expect(sessionState({ authAt: t0, lastActiveAt: t0 + 8 * 3_600_000 }, t0 + 8 * 3_600_000 + 10 * MIN)).toBe("active");
  });

  test("idle after the server limit, which is a little longer than the client lock", () => {
    expect(SERVER_IDLE_MS).toBeGreaterThan(IDLE_LOCK_MS);
    expect(sessionState({ authAt: t0, lastActiveAt: t0 }, t0 + IDLE_LOCK_MS)).toBe("active");
    expect(sessionState({ authAt: t0, lastActiveAt: t0 }, t0 + SERVER_IDLE_MS)).toBe("idle");
  });

  test("expired after 9 hours even when active the whole time", () => {
    expect(sessionState({ authAt: t0, lastActiveAt: t0 + ABSOLUTE_SESSION_MS - 1000 }, t0 + ABSOLUTE_SESSION_MS)).toBe("expired");
  });
});

test("formatCountdown", () => {
  expect(formatCountdown(2 * MIN)).toBe("2:00");
  expect(formatCountdown(61_500)).toBe("1:02");
  expect(formatCountdown(-5)).toBe("0:00");
});

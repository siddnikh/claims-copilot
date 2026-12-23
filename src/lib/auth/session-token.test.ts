import { beforeAll, describe, expect, test } from "bun:test";

beforeAll(() => {
  process.env.SESSION_SECRET ??= "test-secret-test-secret-test-secret-0123";
});

describe("session token", () => {
  test("round-trips and is not readable without the key", async () => {
    const { openSession, sealSession } = await import("@/lib/auth/session-token");
    const now = Date.now();
    const token = await sealSession({ userId: "u1", role: "team_lead", sessionVersion: 3, authAt: now, lastActiveAt: now });
    expect(token.split(".")).toHaveLength(5);
    expect(token).not.toContain("team_lead");
    expect(Buffer.from(token.split(".")[0], "base64url").toString()).toContain("A256GCM");
    expect(await openSession(token)).toEqual({ userId: "u1", role: "team_lead", sessionVersion: 3, authAt: now, lastActiveAt: now });
  });

  test("rejects tampered and garbage tokens", async () => {
    const { openSession, sealSession } = await import("@/lib/auth/session-token");
    const now = Date.now();
    const token = await sealSession({ userId: "u1", role: "officer", sessionVersion: 0, authAt: now, lastActiveAt: now });
    const parts = token.split(".");
    parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith("A") ? "BB" : "AA");
    expect(await openSession(parts.join("."))).toBeNull();
    expect(await openSession("not-a-token")).toBeNull();
    expect(await openSession(undefined)).toBeNull();
  });

  test("reports idle sessions and refuses tokens past the 9-hour limit", async () => {
    const { readSessionToken, sealSession } = await import("@/lib/auth/session-token");
    const now = Date.now();
    const idle = await sealSession({ userId: "u1", role: "officer", sessionVersion: 0, authAt: now - 3_600_000, lastActiveAt: now - 40 * 60_000 });
    expect((await readSessionToken(idle, now))?.state).toBe("idle");
    const old = await sealSession({ userId: "u1", role: "officer", sessionVersion: 0, authAt: now - 10 * 3_600_000, lastActiveAt: now });
    // The JWT's own exp is authAt + 9 h, so decryption itself fails.
    expect(await readSessionToken(old, now)).toBeNull();
  });
});

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import { jobRoutesEnabled, qstashVerifyDisabled, RunJobBody, verifyQstash } from "@/lib/queue/verify";

const VARS = ["QSTASH_TOKEN", "QSTASH_CURRENT_SIGNING_KEY", "QSTASH_NEXT_SIGNING_KEY", "QSTASH_VERIFY_DISABLED"] as const;
const saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));

beforeEach(() => {
  for (const v of VARS) delete process.env[v];
});
afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});

const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");

function sign(key: string, claims: { sub: string; body: string; exp?: number }) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64(
    JSON.stringify({
      iss: "Upstash",
      sub: claims.sub,
      exp: claims.exp ?? now + 300,
      nbf: now,
      iat: now,
      jti: crypto.randomUUID(),
      body: createHash("sha256").update(claims.body).digest("base64url"),
    }),
  );
  const sig = createHmac("sha256", key).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

const req = (signature?: string) =>
  new Request("http://localhost:3000/api/jobs/run", {
    method: "POST",
    headers: signature ? { "upstash-signature": signature } : {},
  });

const withKeys = () => {
  process.env.QSTASH_TOKEN = "token";
  process.env.QSTASH_CURRENT_SIGNING_KEY = "current-key";
  process.env.QSTASH_NEXT_SIGNING_KEY = "next-key";
};

describe("verifyQstash", () => {
  const body = JSON.stringify({ jobId: "job1" });

  test("accepts a delivery signed for this route", async () => {
    withKeys();
    const sig = sign("current-key", { sub: "https://claims.example.in/api/jobs/run", body });
    expect(await verifyQstash(req(sig), body, "/api/jobs/run")).toBe(true);
  });

  test("accepts the next signing key during rotation", async () => {
    withKeys();
    const sig = sign("next-key", { sub: "https://claims.example.in/api/jobs/run", body });
    expect(await verifyQstash(req(sig), body, "/api/jobs/run")).toBe(true);
  });

  test("rejects a delivery signed for the other job route", async () => {
    withKeys();
    const sig = sign("current-key", { sub: "https://claims.example.in/api/jobs/sweep", body });
    expect(await verifyQstash(req(sig), body, "/api/jobs/run")).toBe(false);
  });

  test("rejects a tampered body, a wrong key, an expired token and a missing header", async () => {
    withKeys();
    const sub = "https://claims.example.in/api/jobs/run";
    expect(await verifyQstash(req(sign("current-key", { sub, body })), JSON.stringify({ jobId: "other" }), "/api/jobs/run")).toBe(false);
    expect(await verifyQstash(req(sign("attacker-key", { sub, body })), body, "/api/jobs/run")).toBe(false);
    const expired = sign("current-key", { sub, body, exp: Math.floor(Date.now() / 1000) - 60 });
    expect(await verifyQstash(req(expired), body, "/api/jobs/run")).toBe(false);
    expect(await verifyQstash(req(), body, "/api/jobs/run")).toBe(false);
  });

  test("without signing keys it fails closed, even outside production", async () => {
    expect(process.env.NODE_ENV).not.toBe("production");
    expect(await verifyQstash(req(), "{}", "/api/jobs/run")).toBe(false);
  });

  test("QSTASH_VERIFY_DISABLED skips verification only when QStash is not in use", async () => {
    process.env.QSTASH_VERIFY_DISABLED = "true";
    expect(qstashVerifyDisabled()).toBe(true);
    expect(await verifyQstash(req(), "{}", "/api/jobs/run")).toBe(true);
    process.env.QSTASH_TOKEN = "token";
    expect(qstashVerifyDisabled()).toBe(false);
    expect(await verifyQstash(req(), "{}", "/api/jobs/run")).toBe(false);
  });
});

describe("job route gating", () => {
  test("job routes exist only with QStash or the explicit test opt-in", () => {
    expect(jobRoutesEnabled()).toBe(false);
    process.env.QSTASH_VERIFY_DISABLED = "true";
    expect(jobRoutesEnabled()).toBe(true);
    delete process.env.QSTASH_VERIFY_DISABLED;
    process.env.QSTASH_TOKEN = "token";
    expect(jobRoutesEnabled()).toBe(true);
  });

  test("the run body must carry a string job id", () => {
    expect(RunJobBody.safeParse({ jobId: "cmy09j2iy000012659l848m4i" }).success).toBe(true);
    expect(RunJobBody.safeParse({ jobId: 42 }).success).toBe(false);
    expect(RunJobBody.safeParse({}).success).toBe(false);
  });
});

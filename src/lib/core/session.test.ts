import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { CoreFault, RetryExhaustedError, configureCore, coreSessionStats, getClaimStatus, getPolicy, submitDecision } from "@/lib/core";
import { MockCore } from "@/lib/core/testing/mock-core";

const mock = MockCore.start();
afterAll(() => mock.stop());

let mockState: MockCore;
function fresh(overrides: Parameters<typeof configureCore>[0] = {}) {
  mockState = mock;
  Object.keys(mock.calls).forEach((k) => delete mock.calls[k]);
  mock.faultsSent = {};
  mock.busyNext = 0;
  mock.busyAlways = false;
  mock.expireNextSessionImmediately = 0;
  mock.delayMs = 0;
  mock.delayNext = [];
  mock.loginDelayMs = 0;
  mock.sessions.clear();
  configureCore({
    url: mock.url,
    username: "sandbox",
    password: "starr-sandbox",
    timeoutMs: 2_000,
    ...overrides,
    retry: { maxAttempts: 6, totalBudgetMs: 10_000, baseDelayMs: 5, maxDelayMs: 20, ...overrides.retry },
  });
}

beforeEach(() => fresh());

describe("session", () => {
  test("logs in again and retries when the session expires right after login", async () => {
    mock.expireNextSessionImmediately = 1;
    const member = await getPolicy("STH2400074");
    expect(member.sumInsuredPaise).toBe(50_000_000);
    expect(mockState.faultsSent.SESSION_EXPIRED).toBe(1);
    expect(coreSessionStats().logins).toBe(2);
  });

  test("rotates the token before the 25-call limit so the core never expires it", async () => {
    for (let i = 0; i < 60; i++) await getClaimStatus(`C-${i}`);
    expect(mock.calls.GetClaimStatus).toBe(60);
    expect(mock.faultsSent.SESSION_EXPIRED ?? 0).toBe(0);
    expect(coreSessionStats().logins).toBe(3);
  });

  test("recovers if the core's call limit is tighter than ours", async () => {
    fresh({ maxCalls: 1_000 });
    for (let i = 0; i < 30; i++) await getClaimStatus(`C-${i}`);
    expect(mock.faultsSent.SESSION_EXPIRED).toBe(1);
    expect(coreSessionStats().logins).toBe(2);
  });

  test("concurrent callers share one login", async () => {
    mock.loginDelayMs = 100;
    const results = await Promise.all(Array.from({ length: 15 }, (_, i) => getClaimStatus(`C-${i}`)));
    expect(results).toHaveLength(15);
    expect(mock.calls.Login).toBe(1);
  });

  test("concurrent callers beyond the call budget trigger exactly one extra login", async () => {
    fresh({ maxCalls: 10 });
    mock.loginDelayMs = 50;
    await Promise.all(Array.from({ length: 20 }, (_, i) => getClaimStatus(`C-${i}`)));
    expect(mock.calls.Login).toBe(2);
    expect(mock.faultsSent.SESSION_EXPIRED ?? 0).toBe(0);
  });
});

describe("retry", () => {
  test("retries SYSTEM_BUSY and then succeeds", async () => {
    await getClaimStatus("warm");
    mock.busyNext = 2;
    const res = await getClaimStatus("C-1");
    expect(res.status).toBe("PENDING");
    expect(mock.calls.GetClaimStatus).toBe(4);
  });

  test("retries a timed-out call", async () => {
    fresh({ timeoutMs: 1_000 });
    mock.delayNext = [1_500];
    const res = await getClaimStatus("C-1");
    expect(res.status).toBe("PENDING");
    expect(mock.calls.GetClaimStatus).toBe(2);
  });

  test("POLICY_NOT_FOUND surfaces immediately without retry", async () => {
    const err = await getPolicy("NOPE").catch((e) => e);
    expect(err).toBeInstanceOf(CoreFault);
    expect((err as CoreFault).code).toBe("POLICY_NOT_FOUND");
    expect(mock.calls.GetPolicy).toBe(1);
  });

  test("INVALID_REQUEST surfaces immediately without retry", async () => {
    const err = await submitDecision({ claimId: "", decision: "approve", payablePaise: 100, remarks: "", requestId: "r1" }).catch((e) => e);
    expect((err as CoreFault).code).toBe("INVALID_REQUEST");
    expect(mock.calls.SubmitClaimDecision).toBe(1);
  });

  test("gives up after the attempt bound", async () => {
    mock.busyAlways = true;
    const err = await getClaimStatus("C-1").catch((e) => e);
    expect(err).toBeInstanceOf(RetryExhaustedError);
    expect((err as RetryExhaustedError).attempts).toBe(6);
  });

  test("gives up when the time budget runs out", async () => {
    fresh({ retry: { maxAttempts: 100, totalBudgetMs: 300, baseDelayMs: 50, maxDelayMs: 100 } });
    mock.busyAlways = true;
    const started = Date.now();
    const err = await getClaimStatus("C-1").catch((e) => e);
    expect(err).toBeInstanceOf(RetryExhaustedError);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe("getPolicy", () => {
  test("maps to Member with sum insured in paise", async () => {
    expect(await getPolicy("STH2400074")).toEqual({
      policyNumber: "STH2400074",
      plan: "SMART",
      memberName: "Geeta Menon",
      age: 52,
      gender: "F",
      dateOfBirth: "1974-03-09",
      sumInsuredPaise: 50_000_000,
      firstPolicyStartDate: "2024-01-20",
    });
  });

  test("caches results, including concurrent lookups, but not failures", async () => {
    await Promise.all([getPolicy("STH2400074"), getPolicy("sth2400074"), getPolicy("STH2400074")]);
    await getPolicy("STH2400074");
    expect(mock.calls.GetPolicy).toBe(1);
    await getPolicy("NOPE").catch(() => {});
    await getPolicy("NOPE").catch(() => {});
    expect(mock.calls.GetPolicy).toBe(3);
  });
});

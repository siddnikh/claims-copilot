import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { db } from "@/lib/db";
import { cleanupTestClaims } from "@/lib/testing/claims";

const enqueued: { kind: string; opts: unknown }[] = [];
mock.module("@/lib/queue", () => ({
  enqueue: async (kind: string, opts: unknown) => {
    enqueued.push({ kind, opts });
    return { id: "job" };
  },
  registerHandler: () => {},
  dispatch: async () => {},
  runJob: async () => "skipped",
  enqueueMany: async () => [],
  runInline: async () => [],
  sweep: async () => 0,
}));

const { POST } = await import("./route");
const { GET } = await import("./[id]/route");

// Unique per run: claims that collected audit events cannot be deleted, so ids must not repeat.
const PREFIX = `TEST-OPTIN-${crypto.randomUUID().slice(0, 8)}-`;
const OPT_IN_VARS = [
  "EVAL_HOOK_TOKEN",
  "EVAL_HOOK_UNTIL",
  "EVAL_ALLOWED_FILE_HOSTS",
  "EVAL_RESET_ON_NEW_SUBMISSION",
  "EVAL_PUBLIC_BASE_URL",
  "EVAL_HOOK_CORE_HOSTS",
];
const SANDBOX_CORE = "https://d1zpa9eaxy19y4.cloudfront.net/core";
const coreUrl = process.env.CORE_SOAP_URL;

const cleanup = async () => {
  await cleanupTestClaims({ externalId: { startsWith: PREFIX } });
};
beforeAll(cleanup);
afterAll(async () => {
  await cleanup();
  process.env.CORE_SOAP_URL = coreUrl;
});
beforeEach(() => {
  process.env.EVAL_HOOK_ENABLED = "true";
  process.env.CORE_SOAP_URL = SANDBOX_CORE;
  for (const name of OPT_IN_VARS) delete process.env[name];
  enqueued.length = 0;
});

const FILES = ["https://d2ufls9ug2ki79.cloudfront.net/claims/a.pdf"];
const submission = (claim_id: string, extra: Record<string, unknown> = {}) => ({
  claim_id,
  policy_number: "STH2400074",
  files: FILES,
  network: true,
  ...extra,
});

const post = async (body: unknown) => {
  const res = await POST(
    new Request("http://localhost:3000/api/eval/claims", { method: "POST", body: JSON.stringify(body) }),
  );
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, string> | null };
};

const get = async (url: string) => {
  const id = decodeURIComponent(new URL(url).pathname.split("/").pop()!);
  const res = await GET(new Request(url), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, unknown> | null };
};

const UNKNOWN = { status: "failed", result: null, error: "unknown claim" };

describe("EVAL_HOOK_TOKEN capability status URLs", () => {
  test("status_url carries a capability and GET requires it", async () => {
    process.env.EVAL_HOOK_TOKEN = "s3cret";
    const { status, json } = await post(submission(`${PREFIX}TOK`));
    expect(status).toBe(202);
    const url = new URL(json!.status_url);
    expect(url.pathname).toBe(`/api/eval/claims/${PREFIX}TOK`);
    const t = url.searchParams.get("t");
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);

    expect(await get(url.toString())).toEqual({ status: 200, json: { status: "queued", result: null } });

    const bare = new URL(url);
    bare.search = "";
    expect(await get(bare.toString())).toEqual({ status: 404, json: UNKNOWN });
    bare.searchParams.set("t", t!.replace(/^./, (c) => (c === "A" ? "B" : "A")));
    expect(await get(bare.toString())).toEqual({ status: 404, json: UNKNOWN });
  });

  test("a capability for one claim does not open another", async () => {
    process.env.EVAL_HOOK_TOKEN = "s3cret";
    const a = await post(submission(`${PREFIX}TOKA`));
    const b = await post(submission(`${PREFIX}TOKB`));
    const urlB = new URL(b.json!.status_url);
    urlB.searchParams.set("t", new URL(a.json!.status_url).searchParams.get("t")!);
    expect(await get(urlB.toString())).toEqual({ status: 404, json: UNKNOWN });
  });

  test("a repeat POST returns the same capability", async () => {
    process.env.EVAL_HOOK_TOKEN = "s3cret";
    const first = await post(submission(`${PREFIX}TOKR`));
    const second = await post(submission(`${PREFIX}TOKR`));
    expect(second.json!.status_url).toBe(first.json!.status_url);
  });
});

describe("EVAL_HOOK_UNTIL time box", () => {
  test("a past deadline switches the hook off", async () => {
    process.env.EVAL_HOOK_UNTIL = "2020-01-01T00:00:00Z";
    expect((await post(submission(`${PREFIX}LATE`))).status).toBe(404);
    expect((await get(`http://localhost:3000/api/eval/claims/${PREFIX}LATE`)).status).toBe(404);
    expect(await db.claim.count({ where: { externalId: `${PREFIX}LATE` } })).toBe(0);
  });

  test("a future deadline keeps it on", async () => {
    process.env.EVAL_HOOK_UNTIL = new Date(Date.now() + 3_600_000).toISOString();
    expect((await post(submission(`${PREFIX}EARLY`))).status).toBe(202);
  });

  test("an unparseable deadline fails closed", async () => {
    process.env.EVAL_HOOK_UNTIL = "next tuesday";
    expect((await post(submission(`${PREFIX}GARBLED`))).status).toBe(404);
  });
});

describe("EVAL_ALLOWED_FILE_HOSTS", () => {
  test("files on other hosts are refused before a claim is created", async () => {
    process.env.EVAL_ALLOWED_FILE_HOSTS = "d2ufls9ug2ki79.cloudfront.net";
    const res = await post(submission(`${PREFIX}HOST`, { files: [...FILES, "http://169.254.169.254/latest/meta-data"] }));
    expect(res).toEqual({ status: 400, json: { error: { errors: ["file host not allowed"] } } as never });
    expect(await db.claim.count({ where: { externalId: `${PREFIX}HOST` } })).toBe(0);
    expect(enqueued).toEqual([]);
  });

  test("a leading dot allows subdomains", async () => {
    process.env.EVAL_ALLOWED_FILE_HOSTS = "example.org, .cloudfront.net";
    expect((await post(submission(`${PREFIX}HOSTOK`))).status).toBe(202);
  });
});

describe("EVAL_RESET_ON_NEW_SUBMISSION fingerprint", () => {
  test("an identical repeat does not reset the claim", async () => {
    process.env.EVAL_RESET_ON_NEW_SUBMISSION = "true";
    await post(submission(`${PREFIX}FP-SAME`));
    await db.claim.update({ where: { externalId: `${PREFIX}FP-SAME` }, data: { status: "ready", decision: "approve" } });
    enqueued.length = 0;
    await post(submission(`${PREFIX}FP-SAME`));
    expect(enqueued).toEqual([]);
    expect((await db.claim.findUniqueOrThrow({ where: { externalId: `${PREFIX}FP-SAME` } })).status).toBe("ready");
  });

  test("a different submission replaces a squatted claim and is audited", async () => {
    process.env.EVAL_RESET_ON_NEW_SUBMISSION = "true";
    const squat = await post(submission(`${PREFIX}FP-NEW`, { policy_number: "STH0000001", files: ["https://evil.example/x.pdf"] }));
    await db.claim.update({ where: { externalId: `${PREFIX}FP-NEW` }, data: { status: "ready", decision: "approve", payablePaise: 99 } });
    enqueued.length = 0;

    const real = await post(submission(`${PREFIX}FP-NEW`));
    expect(real.json!.id).toBe(squat.json!.id);
    expect(enqueued).toEqual([{ kind: "claim.ingest", opts: { claimId: real.json!.id, payload: { files: FILES } } }]);
    const row = await db.claim.findUniqueOrThrow({ where: { externalId: `${PREFIX}FP-NEW` } });
    expect(row).toMatchObject({ status: "queued", policyNumber: "STH2400074" });
    expect(await get(real.json!.status_url)).toEqual({ status: 200, json: { status: "queued", result: null } });
    const events = await db.auditEvent.findMany({ where: { claimId: row.id, type: "claim.resubmitted" } });
    expect(events.map((e) => e.payload)).toEqual([{ source: "eval", files: FILES, network: true, reason: "new_submission" }]);
  });

  test("without the flag a different submission still gets the existing claim", async () => {
    await post(submission(`${PREFIX}FP-OFF`, { files: ["https://evil.example/x.pdf"] }));
    enqueued.length = 0;
    await post(submission(`${PREFIX}FP-OFF`));
    expect(enqueued).toEqual([]);
  });
});

describe("EVAL_HOOK_CORE_HOSTS", () => {
  test("the hook is off when the core is not a listed host", async () => {
    process.env.EVAL_HOOK_CORE_HOSTS = "d1zpa9eaxy19y4.cloudfront.net";
    process.env.CORE_SOAP_URL = "https://core.starr.internal/soap";
    expect((await post(submission(`${PREFIX}CORE`))).status).toBe(404);
  });

  test("the hook is on against a listed core", async () => {
    process.env.EVAL_HOOK_CORE_HOSTS = "d1zpa9eaxy19y4.cloudfront.net";
    expect((await post(submission(`${PREFIX}COREOK`))).status).toBe(202);
  });
});

describe("EVAL_PUBLIC_BASE_URL", () => {
  test("status_url uses the configured origin instead of the Host header", async () => {
    process.env.EVAL_PUBLIC_BASE_URL = "https://claims.example.in";
    const { json } = await post(submission(`${PREFIX}BASE`));
    expect(json!.status_url).toBe(`https://claims.example.in/api/eval/claims/${PREFIX}BASE`);
  });
});

describe("defaults that do not change the grader contract", () => {
  test("GET never serves non-eval claims", async () => {
    await db.claim.create({ data: { externalId: `${PREFIX}UPLOAD`, policyNumber: "STH2400074", source: "upload", status: "ready" } });
    expect(await get(`http://localhost:3000/api/eval/claims/${PREFIX}UPLOAD`)).toEqual({ status: 404, json: UNKNOWN });
  });

  test("claim ids containing % are not decoded twice", async () => {
    const { json } = await post(submission(`${PREFIX}50%off`));
    expect(json!.status_url).toBe(`http://localhost:3000/api/eval/claims/${PREFIX}50%25off`);
    expect(await get(json!.status_url)).toEqual({ status: 200, json: { status: "queued", result: null } });
  });

  test("concurrent first POSTs both answer with the one claim", async () => {
    const results = await Promise.all([1, 2, 3].map(() => post(submission(`${PREFIX}RACE`))));
    expect(results.map((r) => r.status)).toEqual([202, 202, 202]);
    expect(new Set(results.map((r) => r.json!.id)).size).toBe(1);
    expect(enqueued).toHaveLength(1);
  });

  test("overlong ids are rejected", async () => {
    expect((await post(submission(`${PREFIX}${"x".repeat(300)}`))).status).toBe(400);
  });
});

import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { db } from "@/lib/db";
import { cleanupTestClaims } from "@/lib/testing/claims";

// The grader's request and response bytes, pinned by a snapshot recorded against the hook as it was before any
// opt-in protection existed. With every opt-in env var unset, this snapshot must never change.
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
const RUN = crypto.randomUUID().slice(0, 8);
const PREFIX = `TEST-CONTRACT-${RUN}-`;
const OPT_IN_VARS = [
  "EVAL_HOOK_TOKEN",
  "EVAL_HOOK_UNTIL",
  "EVAL_ALLOWED_FILE_HOSTS",
  "EVAL_RESET_ON_NEW_SUBMISSION",
  "EVAL_PUBLIC_BASE_URL",
  "EVAL_HOOK_CORE_HOSTS",
];

const cleanup = async () => {
  await cleanupTestClaims({ externalId: { startsWith: PREFIX } });
};

beforeAll(cleanup);
afterAll(cleanup);
beforeEach(() => {
  process.env.EVAL_HOOK_ENABLED = "true";
  for (const name of OPT_IN_VARS) delete process.env[name];
  enqueued.length = 0;
});

const post = (body: unknown) =>
  POST(
    new Request("http://localhost:3000/api/eval/claims", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );

const get = (url: string) => {
  const id = decodeURIComponent(new URL(url).pathname.split("/").pop()!);
  return GET(new Request(url), { params: Promise.resolve({ id }) } as never);
};

async function capture(res: Response, idToMask?: string) {
  const text = await res.text();
  return {
    status: res.status,
    contentType: res.headers.get("content-type"),
    // The run token is masked so the snapshot keeps the exact bytes the grader saw before it existed.
    body: (idToMask ? text.replaceAll(idToMask, "<row-id>") : text).replaceAll(`${RUN}-`, ""),
  };
}

const submission = (claim_id: string) => ({
  claim_id,
  policy_number: "STH2400074",
  files: ["https://d2ufls9ug2ki79.cloudfront.net/claims/a.pdf", "https://d2ufls9ug2ki79.cloudfront.net/claims/b.jpg"],
  network: true,
});

describe("eval hook contract with every opt-in protection off", () => {
  test("first POST queues the claim and returns the status URL", async () => {
    const res = await post(submission(`${PREFIX}NEW`));
    const row = await db.claim.findUniqueOrThrow({ where: { externalId: `${PREFIX}NEW` } });
    expect(await capture(res, row.id)).toMatchSnapshot();
    expect(enqueued).toEqual([{ kind: "claim.ingest", opts: { claimId: row.id, payload: { files: submission("x").files } } }]);
    expect(row).toMatchObject({ policyNumber: "STH2400074", network: true, source: "eval", status: "queued" });
  });

  test("repeat POST for an in-flight claim returns the same status URL without re-queuing", async () => {
    await post(submission(`${PREFIX}REPEAT`));
    enqueued.length = 0;
    const res = await post({ ...submission(`${PREFIX}REPEAT`), files: ["https://example.com/other.pdf"] });
    const row = await db.claim.findUniqueOrThrow({ where: { externalId: `${PREFIX}REPEAT` } });
    expect(await capture(res, row.id)).toMatchSnapshot();
    expect(enqueued).toEqual([]);
  });

  test("POST for a failed claim resets and re-queues it", async () => {
    await post(submission(`${PREFIX}FAILED`));
    await db.claim.update({ where: { externalId: `${PREFIX}FAILED` }, data: { status: "failed", error: "boom" } });
    enqueued.length = 0;
    const res = await post({ ...submission(`${PREFIX}FAILED`), policy_number: "STH2400075", network: false });
    const row = await db.claim.findUniqueOrThrow({ where: { externalId: `${PREFIX}FAILED` } });
    expect(await capture(res, row.id)).toMatchSnapshot();
    expect(enqueued).toHaveLength(1);
    expect(row).toMatchObject({ policyNumber: "STH2400075", network: false, status: "queued", error: null });
  });

  test("network defaults to true and the claim id is URL-encoded in the status URL", async () => {
    const { network: _n, ...body } = submission(`${PREFIX}A B/C`);
    void _n;
    const res = await post(body);
    const row = await db.claim.findUniqueOrThrow({ where: { externalId: `${PREFIX}A B/C` } });
    expect(await capture(res, row.id)).toMatchSnapshot();
    expect(row.network).toBe(true);
  });

  test("invalid bodies are rejected with 400", async () => {
    expect(await capture(await post({ claim_id: "", files: [] }))).toMatchSnapshot();
    expect(await capture(await post("not json"))).toMatchSnapshot();
  });

  test("GET returns the queued status", async () => {
    const res = await post(submission(`${PREFIX}GETQ`));
    const { status_url } = (await res.json()) as { status_url: string };
    expect(await capture(await get(status_url))).toMatchSnapshot();
  });

  test("GET returns the ready result shape", async () => {
    const res = await post(submission(`${PREFIX}GETR`));
    const { status_url } = (await res.json()) as { status_url: string };
    await db.claim.update({
      where: { externalId: `${PREFIX}GETR` },
      data: {
        status: "ready",
        decision: "partial",
        payablePaise: 1234550,
        fraudFlags: ["total_mismatch"],
        fields: {
          patient_name: "Asha Rao",
          admission_date: "2024-03-01",
          discharge_date: "2024-03-04",
          diagnosis: "Dengue fever",
          total_billed: 15000.5,
          extra: "not exposed",
        },
      },
    });
    expect(await capture(await get(status_url))).toMatchSnapshot();
  });

  test("GET for an officer override reports the officer's decision", async () => {
    const res = await post(submission(`${PREFIX}GETO`));
    const { status_url } = (await res.json()) as { status_url: string };
    await db.claim.update({
      where: { externalId: `${PREFIX}GETO` },
      data: { status: "ready", decision: "approve", payablePaise: 100, officerDecision: "reject", officerPayablePaise: 0, fields: {} },
    });
    expect(await capture(await get(status_url))).toMatchSnapshot();
  });

  test("GET for an unknown claim is a 404 with the failed shape", async () => {
    expect(await capture(await get(`http://localhost:3000/api/eval/claims/${PREFIX}MISSING`))).toMatchSnapshot();
  });

  test("the hook is a 404 when EVAL_HOOK_ENABLED is not true", async () => {
    process.env.EVAL_HOOK_ENABLED = "false";
    expect(await capture(await post(submission(`${PREFIX}OFF`)))).toMatchSnapshot();
    expect(await capture(await get(`http://localhost:3000/api/eval/claims/${PREFIX}OFF`))).toMatchSnapshot();
  });
});

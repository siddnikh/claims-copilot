import { existsSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { findPackRoot } from "./offline";
import type { CallRecord, ClaimRun, EvalCase, Prediction, StepTimings } from "./types";

export type UrlOptions = {
  baseUrl: string;
  // Public base URL where the server can fetch "<claim>/<file>". Unset: a local file server is started over the pack.
  filesBaseUrl?: string;
  packDir?: string;
  // Appended to claim ids ("CLM001-<tag>") so a rerun creates fresh claims instead of reading cached results.
  runTag?: string;
  pollMs?: number;
  timeoutMs?: number;
  // Read step timings, LlmCall cost and line items from DATABASE_URL (must be the server's database).
  useDb?: boolean;
  onClaim?: (run: ClaimRun, index: number, total: number) => void;
};

type HookStatus = {
  status: string;
  result: null | { decision: string; payable_amount: number; fields: Record<string, unknown>; fraud_flags: string[] };
  error?: string;
};

// Serves <pack>/claims/<claim>/<file> on 127.0.0.1 so the server under test can download the claim files.
export function serveClaimFiles(packDir: string) {
  const claimsDir = join(findPackRoot(packDir), "claims");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const rel = normalize(decodeURIComponent(new URL(req.url).pathname)).replace(/^\/+/, "");
      const path = join(claimsDir, rel);
      if (rel.startsWith("..") || !path.startsWith(claimsDir) || !existsSync(path)) return new Response("not found", { status: 404 });
      return new Response(readFileSync(path));
    },
  });
  return { baseUrl: `http://127.0.0.1:${server.port}/`, stop: () => server.stop(true) };
}

const emptyPrediction = (status: string, error: string | null): Prediction => ({
  status,
  decision: null,
  payable_amount: null,
  fields: { patient_name: null, admission_date: null, discharge_date: null, diagnosis: null, total_billed: null },
  fraud_flags: [],
  line_amounts: null,
  ruleset_version: null,
  error,
});

const ms = (a: Date | null | undefined, b: Date | null | undefined) => (a && b ? b.getTime() - a.getTime() : null);

// Server-side detail for one claim, from the Job, LlmCall, LineItem and Adjudication tables.
async function fromDatabase(externalId: string) {
  const { db } = await import("@/lib/db");
  const claim = await db.claim.findUnique({
    where: { externalId },
    include: {
      jobs: { select: { kind: true, startedAt: true, finishedAt: true, status: true } },
      llmCalls: true,
      lineItems: { select: { amountPaise: true }, orderBy: { position: "asc" } },
      adjudications: { select: { rulesetVersion: true }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!claim) return null;
  const jobMs = (kind: string) => claim.jobs.filter((j) => j.kind === kind).map((j) => ms(j.startedAt, j.finishedAt)).filter((x): x is number => x !== null);
  const sum = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) : null);
  const timings: StepTimings = {
    downloadMs: sum(jobMs("claim.ingest")),
    pageExtractionMs: jobMs("page.extract"),
    adjudicationMs: sum(jobMs("claim.adjudicate")),
    totalMs: ms(claim.receivedAt, claim.readyAt),
    source: "database",
  };
  const calls: CallRecord[] = claim.llmCalls.map((c) => ({
    step: c.step,
    model: c.model,
    costUsd: c.costUsd,
    inputTokens: c.inputTokens,
    outputTokens: c.outputTokens,
    cacheReadTokens: c.cacheReadTokens,
    latencyMs: c.latencyMs,
    ok: c.ok,
  }));
  return { timings, calls, lineAmounts: claim.lineItems.map((l) => l.amountPaise / 100), rulesetVersion: claim.adjudications[0]?.rulesetVersion ?? null };
}

// Drives a running server through the grader hook exactly as the graders do: POST, then poll status_url.
export async function runUrl(cases: EvalCase[], opts: UrlOptions): Promise<ClaimRun[]> {
  const files = opts.filesBaseUrl ? { baseUrl: opts.filesBaseUrl.replace(/\/?$/, "/"), stop: () => {} } : serveClaimFiles(opts.packDir ?? "data/pack");
  const pollMs = opts.pollMs ?? 2_000;
  const timeoutMs = opts.timeoutMs ?? 10 * 60_000;
  const runs: ClaimRun[] = [];
  try {
    for (const [index, c] of cases.entries()) {
      const externalId = opts.runTag ? `${c.claim_id}-${opts.runTag}` : c.claim_id;
      const notes: string[] = [];
      const started = Date.now();
      let prediction: Prediction;
      try {
        const res = await fetch(new URL("/api/eval/claims", opts.baseUrl), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            claim_id: externalId,
            policy_number: c.policy_number,
            files: c.files.map((f) => (/^https?:\/\//.test(f) ? f : new URL(f.split("/").map(encodeURIComponent).join("/"), files.baseUrl).toString())),
            network: c.network,
          }),
        });
        if (res.status !== 202 && !res.ok) throw new Error(`POST /api/eval/claims -> ${res.status} ${(await res.text()).slice(0, 300)}`);
        const { status_url } = (await res.json()) as { status_url: string };
        let status: HookStatus = { status: "queued", result: null };
        while (Date.now() - started < timeoutMs) {
          const poll = await fetch(status_url);
          status = (await poll.json()) as HookStatus;
          if (status.status === "ready" || status.status === "failed") break;
          await new Promise((r) => setTimeout(r, pollMs));
        }
        if (status.status !== "ready" || !status.result) {
          prediction = emptyPrediction(status.status === "failed" ? "failed" : "timeout", status.error ?? `status ${status.status}`);
        } else {
          const r = status.result;
          prediction = {
            status: "ready",
            decision: r.decision,
            payable_amount: r.payable_amount,
            fields: {
              patient_name: (r.fields.patient_name ?? null) as string | null,
              admission_date: (r.fields.admission_date ?? null) as string | null,
              discharge_date: (r.fields.discharge_date ?? null) as string | null,
              diagnosis: (r.fields.diagnosis ?? null) as string | null,
              total_billed: (r.fields.total_billed ?? null) as number | null,
            },
            fraud_flags: r.fraud_flags ?? [],
            line_amounts: null,
            ruleset_version: null,
            error: null,
          };
        }
      } catch (err) {
        prediction = emptyPrediction("failed", String(err));
      }

      let timings: StepTimings = { downloadMs: null, pageExtractionMs: [], adjudicationMs: null, totalMs: Date.now() - started, source: "client" };
      let calls: CallRecord[] | null = null;
      if (opts.useDb) {
        try {
          const detail = await fromDatabase(externalId);
          if (detail) {
            timings = detail.timings;
            calls = detail.calls;
            prediction.line_amounts = detail.lineAmounts;
            prediction.ruleset_version = detail.rulesetVersion;
          } else notes.push("Claim not found in DATABASE_URL; it is probably not the server's database. Timings are client-side.");
        } catch (err) {
          notes.push(`Database read failed (${String(err).slice(0, 200)}); timings are client-side.`);
        }
      }
      runs.push({ claim_id: c.claim_id, prediction, timings, calls, notes });
      opts.onClaim?.(runs.at(-1)!, index, cases.length);
    }
  } finally {
    files.stop();
  }
  return runs;
}

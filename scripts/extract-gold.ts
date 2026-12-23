// Live extraction scorecard against the gold set. Needs ANTHROPIC_API_KEY; no database.
//
//   bun scripts/extract-gold.ts                      # CLM001..CLM020
//   bun scripts/extract-gold.ts CLM007 CLM019        # selected claims (or --only CLM007,CLM019)
//   bun scripts/extract-gold.ts --fake               # offline: replays annotations through the same pipeline
//   bun scripts/extract-gold.ts --effort low-first CLM001 CLM008   # low, re-read failing pages at medium
//   options: --pack <dir> (default data/pack), --concurrency <n> (default 4),
//            --effort low|medium|high|low-first (default from EXTRACTION_EFFORT, else medium),
//            --escalate low|medium|high|none (re-read effort for pages that fail the checks)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pdfPageCount, pdfSinglePage, sniffMime } from "@/lib/files";
import { EXTRACTION_EFFORT, EXTRACTION_ESCALATION_EFFORT, EXTRACTION_MODEL, extractPageWithModel, mergeExtractedPages, type ExtractedPage, type LlmCallRecord } from "@/lib/extraction";
import { annotationToExtractions, GOLD_CLAIM_IDS, goldLineAmounts, loadAnnotation, loadGoldSet, pageKey, type GoldRow } from "@/lib/extraction/gold";
import { normalizeDate, splitDiagnosis } from "@/lib/extraction/normalize";
import { inferenceResidency, type Effort, type LlmClient, type StructuredRequest, type StructuredResponse } from "@/lib/llm";
import type { DocType, PageExtraction } from "@/lib/types";

const USD_TO_INR = Number(process.env.USD_INR) || 85;
const EVAL_FIELDS = ["patient_name", "admission_date", "discharge_date", "diagnosis", "total_billed"] as const;
type EvalField = (typeof EVAL_FIELDS)[number];

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    pack: { type: "string", default: "data/pack" },
    concurrency: { type: "string", default: "4" },
    effort: { type: "string" },
    escalate: { type: "string" },
    fake: { type: "boolean", default: false },
    only: { type: "string" },
  },
});

const selected = [...positionals, ...(opts.only?.split(",") ?? [])].map((c) => c.trim().toUpperCase()).filter(Boolean);
const claimIds = selected.length ? selected : GOLD_CLAIM_IDS;
const lowFirst = opts.effort === "low-first";
const effort = lowFirst ? "low" : ((opts.effort as Effort | undefined) ?? EXTRACTION_EFFORT);
const escalationEffort =
  opts.escalate === "none" ? null : ((opts.escalate as Effort | undefined) ?? (lowFirst ? "medium" : opts.effort ? null : EXTRACTION_ESCALATION_EFFORT));
const concurrency = Math.max(1, Number(opts.concurrency));

if (!opts.fake && !process.env.ANTHROPIC_API_KEY) {
  console.error("ANTHROPIC_API_KEY is not set. Export it, or run with --fake to exercise the pipeline offline.");
  process.exit(1);
}

function findPackRoot(dir: string) {
  for (const root of [dir, join(dir, "x")]) if (existsSync(join(root, "claims_index.json"))) return root;
  throw new Error(`No claims_index.json under ${dir}. Run \`make data\` or pass --pack.`);
}
const packRoot = findPackRoot(opts.pack!);
const claimsIndex = new Map(
  (JSON.parse(readFileSync(join(packRoot, "claims_index.json"), "utf8")) as { claim_id: string; files: string[] }[]).map((c) => [c.claim_id, c.files]),
);
const gold = loadGoldSet();

type PageJob = { claimId: string; key: string; mimeType: string; bytes: Uint8Array };
type PageOutcome = {
  claimId: string;
  key: string;
  extraction: PageExtraction | null;
  error: string | null;
  calls: LlmCallRecord[];
  escalation: string[];
  wallMs: number;
};

async function pagesOf(claimId: string): Promise<PageJob[]> {
  const files = claimsIndex.get(claimId);
  if (!files) throw new Error(`${claimId} is not in claims_index.json`);
  const jobs: PageJob[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(readFileSync(join(packRoot, "claims", claimId, file)));
    const mimeType = sniffMime(bytes, file);
    const count = mimeType === "application/pdf" ? await pdfPageCount(bytes) : 1;
    for (let i = 0; i < count; i++) {
      const pageBytes = mimeType === "application/pdf" ? await pdfSinglePage(bytes, i) : bytes;
      jobs.push({ claimId, key: pageKey(file, i + 1), mimeType, bytes: pageBytes });
    }
  }
  return jobs;
}

// Offline stand-in: answers each page with what the annotator recorded, in the formats a model would print.
function replayClient(answer: PageExtraction | undefined): LlmClient {
  return {
    async parseStructured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
      void req;
      const dmy = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : null);
      const parsed = answer
        ? { ...answer, admission_date: dmy(answer.admission_date), discharge_date: dmy(answer.discharge_date) }
        : null;
      return {
        parsed: parsed as T | null,
        rawText: null,
        stopReason: "end_turn",
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      };
    },
  };
}

async function runPage(job: PageJob): Promise<PageOutcome> {
  const started = Date.now();
  const client = opts.fake ? replayClient(annotationToExtractions(loadAnnotation(job.claimId)).get(job.key)) : undefined;
  try {
    const { extraction, calls, escalation } = await extractPageWithModel(
      { claimId: job.claimId, pageId: job.key, mimeType: job.mimeType, bytes: job.bytes },
      { client, effort, escalationEffort },
    );
    return { claimId: job.claimId, key: job.key, extraction, error: null, calls, escalation, wallMs: Date.now() - started };
  } catch (err) {
    const calls = (err as { calls?: LlmCallRecord[] }).calls ?? [];
    return { claimId: job.claimId, key: job.key, extraction: null, error: String(err), calls, escalation: [], wallMs: Date.now() - started };
  }
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
        process.stderr.write(".");
      }
    }),
  );
  process.stderr.write("\n");
  return out;
}

const loose = (s: string | null) => (s ? splitDiagnosis(s).name!.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() : null);

function compareField(field: EvalField, predicted: string | number | null, expected: string | number) {
  const exact = predicted === expected;
  let normalized = exact;
  if (!exact && predicted !== null) {
    if (field === "total_billed") normalized = Math.abs(Number(predicted) - Number(expected)) < 1;
    else if (field === "admission_date" || field === "discharge_date") normalized = normalizeDate(String(predicted)) === normalizeDate(String(expected));
    else normalized = loose(String(predicted)) === loose(String(expected));
  }
  return { predicted, expected, exact, normalized };
}

function lineRecall(goldAmounts: number[], predicted: number[]) {
  const remaining = [...predicted];
  let matched = 0;
  for (const amount of goldAmounts) {
    const i = remaining.findIndex((p) => Math.abs(p - amount) < 0.005);
    if (i >= 0) {
      matched++;
      remaining.splice(i, 1);
    }
  }
  return { gold: goldAmounts.length, predicted: predicted.length, matched, extra: remaining.length };
}

const percentile = (xs: number[], p: number) => {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};

async function main() {
  const started = new Date();
  const jobs = (await Promise.all(claimIds.map(pagesOf))).flat();
  const residency = inferenceResidency();
  console.error(
    `${opts.fake ? "FAKE" : EXTRACTION_MODEL} effort=${effort} escalate=${escalationEffort ?? "none"} via ${residency.mode} ${residency.host}: ${jobs.length} pages across ${claimIds.length} claims`,
  );
  const outcomes = await pool(jobs, concurrency, runPage);

  const claims = claimIds.map((claimId) => {
    const g = gold.get(claimId) as GoldRow;
    const annotation = loadAnnotation(claimId);
    const mine = outcomes.filter((o) => o.claimId === claimId);
    const pages: ExtractedPage[] = mine
      .filter((o) => o.extraction)
      .map((o) => ({ pageId: o.key, docType: o.extraction!.doc_type, extraction: o.extraction! }));
    const facts = mergeExtractedPages({ id: claimId, externalId: claimId, claimType: "inpatient", network: true }, pages);
    const billed = facts.lines.reduce((s, l) => s + l.amountPaise, 0) / 100;

    const fields = {
      patient_name: compareField("patient_name", facts.patientName.value, g.patient_name),
      admission_date: compareField("admission_date", facts.admissionDate.value, g.admission_date),
      discharge_date: compareField("discharge_date", facts.dischargeDate.value, g.discharge_date),
      diagnosis: compareField("diagnosis", facts.diagnosis.value, g.diagnosis),
      total_billed: compareField("total_billed", facts.lines.length ? billed : null, g.total_billed),
    };
    const classification = annotation.files.map((f) => {
      const o = mine.find((m) => m.key === pageKey(f.file, f.page));
      return { page: pageKey(f.file, f.page), expected: f.doc_type, predicted: (o?.extraction?.doc_type ?? null) as DocType | null };
    });
    const calls = mine.flatMap((o) => o.calls);
    return {
      claimId,
      fields,
      classification,
      lines: lineRecall(goldLineAmounts(annotation), facts.lines.map((l) => l.amountPaise / 100)),
      printedTotal: { predicted: facts.printedTotalPaise.value === null ? null : facts.printedTotalPaise.value / 100, expected: annotation.bill.printed_total },
      costUsd: calls.reduce((s, c) => s + c.costUsd, 0),
      errors: mine.filter((o) => o.error).map((o) => ({ page: o.key, error: o.error })),
      escalatedPages: mine.filter((o) => o.escalation.length).length,
      pages: mine.map((o) => ({ page: o.key, escalation: o.escalation, wallMs: o.wallMs, apiMs: o.calls.reduce((s, c) => s + c.latencyMs, 0), calls: o.calls, extraction: o.extraction })),
    };
  });

  const allCalls = outcomes.flatMap((o) => o.calls);
  const totalUsd = allCalls.reduce((s, c) => s + c.costUsd, 0);
  const sum = (f: (c: LlmCallRecord) => number) => allCalls.reduce((s, c) => s + f(c), 0);
  const cacheRead = sum((c) => c.cacheReadTokens);
  const cacheWrite = sum((c) => c.cacheWriteTokens);
  // inputTokens already includes cache writes (see LlmCallRecord), so the prompt total is input + cache reads.
  const promptTokens = sum((c) => c.inputTokens) + cacheRead;
  const escalated = outcomes.filter((o) => o.escalation.length);
  const escalationReasons: Record<string, number> = {};
  for (const o of escalated) for (const r of o.escalation) escalationReasons[r.split(":")[0]] = (escalationReasons[r.split(":")[0]] ?? 0) + 1;
  const classified = claims.flatMap((c) => c.classification);
  const lineTotals = claims.reduce((acc, c) => ({ gold: acc.gold + c.lines.gold, matched: acc.matched + c.lines.matched, extra: acc.extra + c.lines.extra }), { gold: 0, matched: 0, extra: 0 });
  const fieldSummary = Object.fromEntries(
    EVAL_FIELDS.map((f) => [f, { exact: claims.filter((c) => c.fields[f].exact).length, normalized: claims.filter((c) => c.fields[f].normalized).length, of: claims.length }]),
  );
  const extractions = outcomes.flatMap((o) => (o.extraction ? [o.extraction] : []));
  const sourced = extractions.flatMap((e) => e.sources ?? []);
  const lineItems = extractions.flatMap((e) => e.line_items);
  const sources = {
    fieldSources: sourced.length,
    fieldBoxes: sourced.filter((x) => x.w > 0 && x.h > 0).length,
    fieldQuotes: sourced.filter((x) => x.quote).length,
    lines: lineItems.length,
    lineBoxes: lineItems.filter((l) => l.box).length,
    lineQuotes: lineItems.filter((l) => l.quote).length,
  };
  const wall = outcomes.map((o) => o.wallMs);
  const api = outcomes.map((o) => o.calls.reduce((s, c) => s + c.latencyMs, 0));

  const report = {
    startedAt: started.toISOString(),
    mode: opts.fake ? "fake" : "live",
    model: EXTRACTION_MODEL,
    effort,
    escalationEffort,
    residency,
    claims: claimIds,
    summary: {
      fields: fieldSummary,
      pageClassification: { correct: classified.filter((c) => c.predicted === c.expected).length, of: classified.length, errors: classified.filter((c) => c.predicted !== c.expected) },
      lineItemAmountRecall: { ...lineTotals, recall: lineTotals.gold ? lineTotals.matched / lineTotals.gold : null },
      cost: {
        usd: totalUsd,
        inr: totalUsd * USD_TO_INR,
        usdPerClaim: totalUsd / claims.length,
        inrPerClaim: (totalUsd * USD_TO_INR) / claims.length,
        usdToInr: USD_TO_INR,
        inputTokens: sum((c) => c.inputTokens),
        outputTokens: sum((c) => c.outputTokens),
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        cacheHitRate: promptTokens ? cacheRead / promptTokens : null,
        calls: allCalls.length,
        callsByStep: Object.fromEntries([...new Set(allCalls.map((c) => c.step))].map((step) => [step, allCalls.filter((c) => c.step === step).length])),
      },
      escalation: { pages: escalated.length, of: outcomes.length, rate: outcomes.length ? escalated.length / outcomes.length : 0, reasons: escalationReasons },
      latencyPerPageMs: {
        wallMean: Math.round(wall.reduce((a, b) => a + b, 0) / Math.max(wall.length, 1)),
        wallP50: percentile(wall, 50),
        wallP95: percentile(wall, 95),
        apiMean: Math.round(api.reduce((a, b) => a + b, 0) / Math.max(api.length, 1)),
        apiMax: Math.max(0, ...api),
      },
      pageErrors: outcomes.filter((o) => o.error).length,
      sources,
      knownGoldCaveats: ["CLM016 gold dates are the untampered ones and appear on no document; printed discharge date is 2026-10-14."],
    },
    perClaim: claims,
  };

  mkdirSync("data/evals", { recursive: true });
  const outPath = join("data/evals", `extraction-${opts.fake ? "fake-" : ""}${started.toISOString().replace(/[:.]/g, "-")}.json`);
  writeFileSync(outPath, JSON.stringify(report, null, 2));

  const mark = (r: { exact: boolean; normalized: boolean }) => (r.exact ? "ok" : r.normalized ? "~" : "X");
  console.log(["claim", "name", "admit", "disch", "diag", "billed", "pages", "lines", "usd", "errors"].join("\t"));
  for (const c of claims) {
    const pagesOk = c.classification.filter((x) => x.predicted === x.expected).length;
    console.log(
      [c.claimId, ...EVAL_FIELDS.map((f) => mark(c.fields[f])), `${pagesOk}/${c.classification.length}`, `${c.lines.matched}/${c.lines.gold}${c.lines.extra ? `+${c.lines.extra}` : ""}`, c.costUsd.toFixed(3), c.errors.length].join("\t"),
    );
  }
  console.log("\nfield\texact\tnormalized");
  for (const f of EVAL_FIELDS) console.log(`${f}\t${fieldSummary[f].exact}/${claims.length}\t${fieldSummary[f].normalized}/${claims.length}`);
  const s = report.summary;
  console.log(`\npage classification ${s.pageClassification.correct}/${s.pageClassification.of}; line amount recall ${lineTotals.matched}/${lineTotals.gold} (${lineTotals.extra} extra)`);
  console.log(
    `cost $${totalUsd.toFixed(3)} = ₹${(totalUsd * USD_TO_INR).toFixed(2)} (₹${s.cost.inrPerClaim.toFixed(2)} per claim); tokens in ${s.cost.inputTokens} out ${s.cost.outputTokens}; cache read ${cacheRead} write ${cacheWrite} (hit rate ${s.cost.cacheHitRate === null ? "n/a" : `${(s.cost.cacheHitRate * 100).toFixed(1)}%`})`,
  );
  console.log(`escalated ${escalated.length}/${outcomes.length} pages to ${escalationEffort ?? "none"}: ${JSON.stringify(escalationReasons)}`);
  console.log(
    `source regions: ${sources.fieldBoxes}/${sources.fieldSources} field sources boxed (${sources.fieldQuotes} quoted); ${sources.lineBoxes}/${sources.lines} lines boxed (${sources.lineQuotes} quoted)`,
  );
  console.log(`latency per page: wall mean ${s.latencyPerPageMs.wallMean} ms, p95 ${s.latencyPerPageMs.wallP95} ms; page errors ${s.pageErrors}`);
  console.log(`wrote ${outPath}`);
}

await main();

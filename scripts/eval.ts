// Evaluation runner over the gold set plus evals/cases/*.json. See evals/README.md.
//
//   bun scripts/eval.ts --fake                         # offline, free, deterministic (make eval-fake)
//   bun scripts/eval.ts --live --yes                   # real Claude extraction; prints a cost estimate without --yes
//   bun scripts/eval.ts --url http://localhost:3000 --yes [--run-tag r1]   # through the grader hook
//
// Options: --gold <path> --cases <dir> --no-cases --only CLM001,CLM002 --pack <dir> --concurrency <n>
//          --effort low|medium|high --members fixtures|core --usd-to-inr <rate> --out <dir> --gate --no-write
//          --files-base-url <url> --poll-ms <n> --timeout-ms <n> --no-db
import { parseArgs } from "node:util";
import { ENGINE_VERSION, RULESET_VERSION } from "@/lib/adjudication";
import { loadCases, DEFAULT_CASES_DIR, DEFAULT_GOLD_PATH } from "@/lib/evals/cases";
import { aggregate, DEFAULT_USD_TO_INR } from "@/lib/evals/metrics";
import { countPages, estimatedUsdPerPage, EXTRACTION_EFFORT, EXTRACTION_MODEL, runOffline } from "@/lib/evals/offline";
import { buildReport, gateFailures, renderMarkdown, writeReport } from "@/lib/evals/report";
import type { ClaimRun, EvalMode } from "@/lib/evals/types";
import { runUrl } from "@/lib/evals/url";
import type { Effort } from "@/lib/llm";

const { values: o } = parseArgs({
  options: {
    fake: { type: "boolean", default: false },
    live: { type: "boolean", default: false },
    url: { type: "string" },
    yes: { type: "boolean", default: false },
    gold: { type: "string", default: DEFAULT_GOLD_PATH },
    cases: { type: "string", default: DEFAULT_CASES_DIR },
    "no-cases": { type: "boolean", default: false },
    only: { type: "string" },
    pack: { type: "string", default: "data/pack" },
    concurrency: { type: "string", default: "4" },
    effort: { type: "string" },
    members: { type: "string" },
    "usd-to-inr": { type: "string" },
    out: { type: "string", default: "evals/results" },
    gate: { type: "boolean", default: false },
    "no-write": { type: "boolean", default: false },
    "files-base-url": { type: "string" },
    "run-tag": { type: "string" },
    "poll-ms": { type: "string" },
    "timeout-ms": { type: "string" },
    "no-db": { type: "boolean", default: false },
  },
});

const die = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};

const modes = [o.fake && "fake", o.live && "live", o.url && "url"].filter(Boolean) as EvalMode[];
if (modes.length !== 1) die("Pick exactly one mode: --fake, --live or --url <base-url>.");
const mode = modes[0];
const usdToInr = Number(o["usd-to-inr"] ?? process.env.USD_TO_INR ?? DEFAULT_USD_TO_INR);
if (!Number.isFinite(usdToInr) || usdToInr <= 0) die("--usd-to-inr must be a positive number.");
const effort = (o.effort as Effort | undefined) ?? EXTRACTION_EFFORT;
if (o.members && o.members !== "fixtures" && o.members !== "core") die("--members must be fixtures or core.");

const loaded = loadCases({ goldPath: o.gold, casesDir: o["no-cases"] ? null : o.cases });
const only = o.only ? new Set(o.only.split(",").map((s) => s.trim().toUpperCase())) : null;
const cases = only ? loaded.cases.filter((c) => only.has(c.claim_id.toUpperCase())) : loaded.cases;
if (!cases.length) die("No cases selected.");
if (only) console.error("Note: --only runs a subset, so duplicate-bill cases may lack the earlier claim they copy.");

function git() {
  try {
    const commit = Bun.spawnSync(["git", "rev-parse", "HEAD"]).stdout.toString().trim() || null;
    const dirty = Bun.spawnSync(["git", "status", "--porcelain", "--", "src", "scripts", "data/gold", "evals/cases"]).stdout.toString().trim().length > 0;
    return { commit, dirty };
  } catch {
    return { commit: null, dirty: null };
  }
}

async function confirmSpend() {
  let estimate = "unknown (pack not found, so pages cannot be counted)";
  try {
    const pages = await countPages(cases, o.pack!);
    const usd = pages * estimatedUsdPerPage();
    estimate = `${pages} pages x ~$${estimatedUsdPerPage().toFixed(3)} = ~$${usd.toFixed(2)} (~₹${(usd * usdToInr).toFixed(0)}), an upper-end guess`;
  } catch (err) {
    if (mode === "live") die(String((err as Error).message));
  }
  console.error(`${mode} eval of ${cases.length} claims with ${EXTRACTION_MODEL} (effort ${effort}). Estimated model cost: ${estimate}.`);
  if (!o.yes) die("Nothing was spent. Rerun with --yes to proceed.");
}

const progress = (run: ClaimRun, i: number, total: number) => {
  const p = run.prediction;
  console.error(`[${i + 1}/${total}] ${run.claim_id} ${p.status} ${p.decision ?? "-"} ${p.payable_amount ?? "-"} ${p.fraud_flags.join(",") || ""}${p.error ? ` error: ${p.error.slice(0, 160)}` : ""}`);
};

const startedAt = new Date().toISOString();
let runs: ClaimRun[];
if (mode === "fake") {
  runs = await runOffline(cases, { mode: "fake" });
} else if (mode === "live") {
  if (!process.env.ANTHROPIC_API_KEY) die("ANTHROPIC_API_KEY is not set. Export it, or use --fake.");
  await confirmSpend();
  const members = (o.members as "fixtures" | "core" | undefined) ?? (process.env.CORE_SOAP_URL ? "core" : "fixtures");
  if (members === "fixtures") console.error("Member records come from fixtures (CORE_SOAP_URL unset or --members fixtures).");
  runs = await runOffline(cases, { mode: "live", packDir: o.pack, concurrency: Number(o.concurrency), effort, members, onClaim: progress });
} else {
  await confirmSpend();
  runs = await runUrl(cases, {
    baseUrl: o.url!,
    filesBaseUrl: o["files-base-url"],
    packDir: o.pack,
    runTag: o["run-tag"],
    pollMs: o["poll-ms"] ? Number(o["poll-ms"]) : undefined,
    timeoutMs: o["timeout-ms"] ? Number(o["timeout-ms"]) : undefined,
    useDb: !o["no-db"] && !!process.env.DATABASE_URL,
    onClaim: progress,
  });
}

const report = buildReport(
  {
    mode,
    startedAt,
    finishedAt: new Date().toISOString(),
    git: git(),
    gold: loaded.gold,
    caseFiles: loaded.caseFiles,
    rulesetVersion: RULESET_VERSION,
    engineVersion: ENGINE_VERSION,
    extraction: mode === "fake" ? null : { model: EXTRACTION_MODEL, effort },
    target: mode === "url" ? o.url! : null,
    usdToInr,
    argv: process.argv.slice(2),
  },
  aggregate(cases, runs, usdToInr),
);

const md = renderMarkdown(report);
console.log(md.split("## Fields")[0].trimEnd());
if (!o["no-write"]) {
  const paths = writeReport(report, o.out);
  console.log(`\nwrote ${paths.json}\nwrote ${paths.md}`);
}
if (o.gate) {
  const failures = gateFailures(report);
  if (failures.length) {
    console.error(`\nGate failed (${failures.length}):\n${failures.map((f) => `  ${f}`).join("\n")}`);
    process.exit(1);
  }
  console.error("\nGate passed: decision, payable and fraud flags match on every case.");
}

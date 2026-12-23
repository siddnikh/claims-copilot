import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FRAUD_FLAGS } from "@/lib/types";
import { DECISION_LABELS, type Aggregate } from "./metrics";
import { EVAL_FIELDS } from "./normalize";
import type { CaseSource } from "./cases";
import type { EvalMode } from "./types";

export type RunMeta = {
  mode: EvalMode;
  startedAt: string;
  finishedAt: string;
  git: { commit: string | null; dirty: boolean | null };
  gold: CaseSource;
  caseFiles: CaseSource[];
  rulesetVersion: string;
  engineVersion: string;
  extraction: { model: string; effort: string } | null;
  target: string | null;
  usdToInr: number;
  argv: string[];
};

export type Report = { schema: 1; meta: RunMeta; metrics: Omit<Aggregate, "perClaim">; perClaim: Aggregate["perClaim"] };

export function buildReport(meta: RunMeta, agg: Aggregate): Report {
  const { perClaim, ...metrics } = agg;
  return { schema: 1, meta, metrics, perClaim };
}

const pct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);
const num = (x: number | null, digits = 3) => (x === null ? "n/a" : x.toFixed(digits));
const inr = (x: number | null, digits = 2) => (x === null ? "n/a" : `₹${x.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`);
const msOrNa = (x: number | null) => (x === null ? "n/a" : `${x.toLocaleString("en-IN")} ms`);
const row = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;

export function renderMarkdown(r: Report): string {
  const { meta, metrics: m, perClaim } = r;
  const out: string[] = [];
  out.push(`# Eval run: ${meta.mode}, ${meta.startedAt}`, "");
  out.push(
    `- Gold set: \`${meta.gold.path}\` (${meta.gold.cases} cases, sha256 ${meta.gold.sha256.slice(0, 12)})`,
    `- Extra case files: ${meta.caseFiles.length ? meta.caseFiles.map((f) => `\`${f.path}\` (${f.cases})`).join(", ") : "none"}`,
    `- Ruleset ${meta.rulesetVersion}, engine ${meta.engineVersion}${meta.extraction ? `, extraction ${meta.extraction.model} effort ${meta.extraction.effort}` : ", extraction replaced by gold annotations"}`,
    `- Commit ${meta.git.commit?.slice(0, 10) ?? "unknown"}${meta.git.dirty ? " (uncommitted changes)" : ""}${meta.target ? `, target ${meta.target}` : ""}`,
    `- Claims scored: ${m.claims}, not ready: ${m.failed}`,
    "",
  );

  out.push("## Headline", "");
  out.push(row(["Metric", "Value"]), row(["---", "---"]));
  out.push(
    row(["Field F1 (micro, 5 fields)", num(m.fieldsMicro.f1)]),
    row(["Line-item amount recall", `${pct(m.lineItems.recall)} (${m.lineItems.matched}/${m.lineItems.gold}, ${m.lineItems.extra} extra)`]),
    row(["Payable exact match", `${pct(m.payable.exactMatchRate)} (${m.payable.exactMatch}/${m.claims})`]),
    row(["Payable mean abs error", inr(m.payable.meanAbsError)]),
    row(["Payable max abs error", inr(m.payable.maxAbsError)]),
    row(["Decision accuracy", `${pct(m.decision.accuracy)} (${m.decision.correct}/${m.claims})`]),
    row(["Fraud flag precision / recall", `${num(m.fraud.micro.precision)} / ${num(m.fraud.micro.recall)}`]),
    row(["Cost per claim", m.cost ? `${inr(m.cost.inrPerClaim)} ($${num(m.cost.usdPerClaim, 4)}, at ₹${m.cost.usdToInr}/USD)` : "n/a (no LlmCall data)"]),
    row(["Total latency per claim (p50 / p95)", `${msOrNa(m.latencyMs.total.p50)} / ${msOrNa(m.latencyMs.total.p95)}`]),
    "",
  );

  out.push("## Fields", "", row(["Field", "Precision", "Recall", "F1", "TP", "FP", "FN"]), row(["---", "---", "---", "---", "---", "---", "---"]));
  for (const f of EVAL_FIELDS) {
    const s = m.fields[f];
    out.push(row([f, num(s.precision), num(s.recall), num(s.f1), s.tp, s.fp, s.fn]));
  }
  out.push("");

  out.push("## Decisions (rows expected, columns predicted)", "", row(["", ...DECISION_LABELS]), row(["---", ...DECISION_LABELS.map(() => "---")]));
  for (const [expected, cols] of Object.entries(m.decision.confusion)) out.push(row([expected, ...DECISION_LABELS.map((p) => cols[p] ?? 0)]));
  out.push("");

  out.push("## Fraud flags", "", row(["Flag", "Precision", "Recall", "TP", "FP", "FN"]), row(["---", "---", "---", "---", "---", "---"]));
  for (const f of FRAUD_FLAGS) {
    const s = m.fraud.perFlag[f];
    out.push(row([f, num(s.precision), num(s.recall), s.tp, s.fp, s.fn]));
  }
  out.push(`\nClaims with exactly the expected flags: ${m.fraud.exactClaims}/${m.claims}.${m.fraud.unknownFlags.length ? ` Unknown flags reported: ${m.fraud.unknownFlags.join(", ")}.` : ""}`, "");

  out.push(`## Latency per step (${m.latencyMs.source.join(", ")} timings)`, "", row(["Step", "n", "mean", "p50", "p95", "max"]), row(["---", "---", "---", "---", "---", "---"]));
  for (const [step, d] of Object.entries({ download: m.latencyMs.download, "page extraction (per page)": m.latencyMs.pageExtraction, adjudication: m.latencyMs.adjudication, total: m.latencyMs.total })) {
    out.push(row([step, d.n, msOrNa(d.mean), msOrNa(d.p50), msOrNa(d.p95), msOrNa(d.max)]));
  }
  out.push("");

  if (m.cost) {
    out.push("## Cost", "", `${m.cost.calls} model calls (${m.cost.failedCalls} failed), ${m.cost.inputTokens.toLocaleString("en-IN")} input, ${m.cost.outputTokens.toLocaleString("en-IN")} output, ${m.cost.cacheReadTokens.toLocaleString("en-IN")} cache-read tokens. Total ${inr(m.cost.inr)} ($${num(m.cost.usd, 4)}).`, "");
    for (const [step, s] of Object.entries(m.cost.byStep)) out.push(`- ${step}: ${s.calls} calls, ${inr(s.inr)}`);
    out.push("");
  }

  const misses = perClaim.filter((c) => !c.decision.match || !c.payable.exact || !c.fraud.exact || EVAL_FIELDS.some((f) => !c.fields[f].match) || c.status !== "ready");
  out.push("## Per claim", "", row(["Claim", "Decision (exp → got)", "Payable (exp → got)", "Fraud flags (exp → got)", "Field misses", "Lines", "Total ms"]), row(["---", "---", "---", "---", "---", "---", "---"]));
  for (const c of perClaim) {
    const fieldMisses = EVAL_FIELDS.filter((f) => !c.fields[f].match).map((f) => `${f}: ${JSON.stringify(c.fields[f].predicted)} ≠ ${JSON.stringify(c.fields[f].expected)}`);
    out.push(
      row([
        c.claim_id,
        `${c.decision.match ? "" : "**"}${c.decision.expected} → ${c.decision.predicted ?? "none"}${c.decision.match ? "" : "**"}`,
        `${c.payable.exact ? "" : "**"}${c.payable.expected} → ${c.payable.predicted ?? "none"}${c.payable.exact ? "" : "**"}`,
        `${c.fraud.exact ? "" : "**"}${c.fraud.expected.join(", ") || "-"} → ${c.fraud.predicted.join(", ") || "-"}${c.fraud.exact ? "" : "**"}`,
        fieldMisses.join("; ") || "-",
        c.lines ? `${c.lines.matched}/${c.lines.gold}${c.lines.extra ? ` +${c.lines.extra}` : ""}` : "n/a",
        msOrNa(c.timings.totalMs),
      ]),
    );
  }
  out.push("", `${misses.length} of ${perClaim.length} claims differ from expected somewhere (bold cells, or a field miss).`);
  const notes = perClaim.filter((c) => c.notes.length || c.error);
  if (notes.length) {
    out.push("", "## Notes", "");
    for (const c of notes) out.push(`- ${c.claim_id}: ${[c.error, ...c.notes].filter(Boolean).join("; ")}`);
  }
  return out.join("\n") + "\n";
}

export function writeReport(r: Report, dir = "evals/results") {
  mkdirSync(dir, { recursive: true });
  const stamp = r.meta.startedAt.replace(/[:.]/g, "-");
  const base = join(dir, `${stamp}-${r.meta.mode}`);
  writeFileSync(`${base}.json`, JSON.stringify(r, null, 2) + "\n");
  writeFileSync(`${base}.md`, renderMarkdown(r));
  return { json: `${base}.json`, md: `${base}.md` };
}

// Thresholds for --gate. Decision, payable and fraud flags must be exact on every case; fields are reported, not
// gated, because the gold set has a known field caveat (CLM016's dates appear on no document).
export function gateFailures(r: Report): string[] {
  const failures: string[] = [];
  for (const c of r.perClaim) {
    if (c.status !== "ready") failures.push(`${c.claim_id}: status ${c.status}${c.error ? ` (${c.error})` : ""}`);
    else {
      if (!c.decision.match) failures.push(`${c.claim_id}: decision ${c.decision.predicted}, expected ${c.decision.expected}`);
      if (!c.payable.exact) failures.push(`${c.claim_id}: payable ${c.payable.predicted}, expected ${c.payable.expected}`);
      if (!c.fraud.exact) failures.push(`${c.claim_id}: fraud flags [${c.fraud.predicted.join(", ")}], expected [${c.fraud.expected.join(", ")}]`);
    }
  }
  return failures;
}

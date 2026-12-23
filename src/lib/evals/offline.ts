import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { adjudicate } from "@/lib/adjudication";
import { memberFromCore, type CoreMemberRecord } from "@/lib/adjudication/fixtures";
import { getPolicy } from "@/lib/core";
import { download, pdfPageCount, pdfSinglePage, sniffMime } from "@/lib/files";
import { detectFraud, reportedFraudFlags } from "@/lib/fraud";
import type { PriorBill } from "@/lib/fraud/checks";
import { EXTRACTION_EFFORT, EXTRACTION_MODEL, ExtractionError, extractPageWithModel, mergeExtractedPages, type ExtractedPage, type LlmCallRecord } from "@/lib/extraction";
import { annotationToExtractions, pageKey, type Annotation } from "@/lib/extraction/gold";
import { normalizeExtraction } from "@/lib/extraction/normalize";
import { costUsd, type Effort } from "@/lib/llm";
import type { ClaimFacts, Member, PageExtraction } from "@/lib/types";
import { hookFields } from "./hook";
import type { CallRecord, ClaimRun, EvalCase } from "./types";

export type OfflineOptions = {
  mode: "fake" | "live";
  root?: string;
  // Live only: the unzipped claims pack (contains claims_index.json and claims/<id>/<file>).
  packDir?: string;
  // Live only: pages read in parallel within one claim. Claims always run one after another.
  concurrency?: number;
  effort?: Effort;
  // Where the member record comes from. Fake mode always uses fixtures; live defaults to the SOAP core.
  members?: "fixtures" | "core";
  onClaim?: (run: ClaimRun, index: number, total: number) => void;
};

type PageInput = { key: string; mimeType: string; bytes: Uint8Array };

const elapsed = (from: number) => Math.round((performance.now() - from) * 10) / 10;

export function findPackRoot(dir: string) {
  for (const root of [dir, join(dir, "x")]) if (existsSync(join(root, "claims_index.json"))) return root;
  throw new Error(`No claims_index.json under ${dir}. Run \`make data\` or pass --pack <dir>.`);
}

function loadAnnotationFile(root: string, path: string): Annotation & { member?: CoreMemberRecord } {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

function fixtureMember(root: string, c: EvalCase, annotation: { claim_id: string; member?: CoreMemberRecord } | null): Member | null {
  if (annotation?.member) return memberFromCore(annotation.member);
  const path = join(root, "data/fixtures/members.json");
  if (!existsSync(path)) return null;
  const members = JSON.parse(readFileSync(path, "utf8")) as Record<string, CoreMemberRecord>;
  const record = members[c.claim_id] ?? (annotation ? members[annotation.claim_id] : undefined) ?? Object.values(members).find((m) => m.PolicyNumber === c.policy_number);
  return record ? memberFromCore(record) : null;
}

// What a model would print for a page (day-first dates), so the real normaliser runs on it.
function asModelOutput(e: PageExtraction): PageExtraction {
  const dmy = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso.split("-").reverse().join("/") : iso);
  return { ...e, admission_date: dmy(e.admission_date), discharge_date: dmy(e.discharge_date), document_date: dmy(e.document_date) };
}

async function readPages(c: EvalCase, packRoot: string): Promise<PageInput[]> {
  const pages: PageInput[] = [];
  for (const file of c.files) {
    const isUrl = /^https?:\/\//.test(file);
    const name = isUrl ? decodeURIComponent(new URL(file).pathname.split("/").pop() ?? file) : file.split("/").pop()!;
    const fetched = isUrl ? await download(file) : { bytes: new Uint8Array(readFileSync(join(packRoot, "claims", file))), contentType: null };
    const mimeType = sniffMime(fetched.bytes, name, fetched.contentType);
    const count = mimeType === "application/pdf" ? await pdfPageCount(fetched.bytes) : 1;
    for (let i = 0; i < count; i++) {
      pages.push({ key: pageKey(name, i + 1), mimeType, bytes: mimeType === "application/pdf" ? await pdfSinglePage(fetched.bytes, i) : fetched.bytes });
    }
  }
  return pages;
}

export async function countPages(cases: EvalCase[], packDir: string) {
  const packRoot = findPackRoot(packDir);
  let pages = 0;
  for (const c of cases) {
    for (const file of c.files) {
      if (/^https?:\/\//.test(file)) {
        pages++;
        continue;
      }
      const bytes = new Uint8Array(readFileSync(join(packRoot, "claims", file)));
      pages += sniffMime(bytes, file) === "application/pdf" ? await pdfPageCount(bytes) : 1;
    }
  }
  return pages;
}

// A deliberately high per-page guess for --yes prompts: one image or PDF page plus the cached system prompt,
// and medium-effort thinking. Real runs report actual cost from token usage.
export const ESTIMATED_PAGE_USAGE = { inputTokens: 3_000, outputTokens: 4_000, cacheReadTokens: 3_000, cacheWriteTokens: 0 };
export const estimatedUsdPerPage = (model = EXTRACTION_MODEL) => costUsd(model, ESTIMATED_PAGE_USAGE);

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

const toCallRecord = (c: LlmCallRecord): CallRecord => ({
  step: c.step,
  model: c.model,
  costUsd: c.costUsd,
  inputTokens: c.inputTokens,
  outputTokens: c.outputTokens,
  cacheReadTokens: c.cacheReadTokens,
  latencyMs: c.latencyMs,
  ok: c.ok,
});

// Same retry budget as the page.extract job (4 attempts), minus the queue's backoff.
async function extractLive(claimId: string, page: PageInput, effort: Effort) {
  const calls: LlmCallRecord[] = [];
  let lastError: unknown;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await extractPageWithModel({ claimId, pageId: page.key, mimeType: page.mimeType, bytes: page.bytes }, { effort });
      return { extraction: r.extraction, calls: [...calls, ...r.calls], error: null };
    } catch (err) {
      lastError = err;
      if (err instanceof ExtractionError) calls.push(...err.calls);
      if (err instanceof ExtractionError && !err.retryable) break;
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  return { extraction: null, calls, error: String(lastError) };
}

// Runs every case in-process, one claim after another, with no database. Cross-claim duplicate checks see the
// claims already processed in this run, the way the hidden claims reach the deployed hook in sequence.
export async function runOffline(cases: EvalCase[], opts: OfflineOptions): Promise<ClaimRun[]> {
  const root = opts.root ?? process.cwd();
  const packRoot = opts.mode === "live" ? findPackRoot(opts.packDir ?? join(root, "data/pack")) : null;
  const effort = opts.effort ?? EXTRACTION_EFFORT;
  const members = opts.mode === "fake" ? "fixtures" : (opts.members ?? "core");
  const priors: PriorBill[] = [];
  const runs: ClaimRun[] = [];

  for (const [index, c] of cases.entries()) {
    const notes: string[] = [];
    const calls: CallRecord[] = [];
    const started = performance.now();
    let downloadMs: number | null = null;
    const pageExtractionMs: number[] = [];
    let adjudicationMs: number | null = null;

    const fail = (error: string): ClaimRun => ({
      claim_id: c.claim_id,
      prediction: {
        status: "failed",
        decision: null,
        payable_amount: null,
        fields: { patient_name: null, admission_date: null, discharge_date: null, diagnosis: null, total_billed: null },
        fraud_flags: [],
        line_amounts: null,
        ruleset_version: null,
        error,
      },
      timings: { downloadMs, pageExtractionMs, adjudicationMs, totalMs: elapsed(started), source: "in_process" },
      calls: opts.mode === "fake" ? [] : calls,
      notes,
    });

    try {
      const annotation = c.annotation_path ? loadAnnotationFile(root, c.annotation_path) : null;
      const pages: ExtractedPage[] = [];
      const unreadablePageIds: string[] = [];

      if (opts.mode === "fake") {
        if (!annotation) {
          notes.push("No annotation: fake mode needs one to stand in for page extraction.");
          runs.push(fail("no annotation"));
          opts.onClaim?.(runs.at(-1)!, index, cases.length);
          continue;
        }
        downloadMs = elapsed(started);
        for (const [key, e] of annotationToExtractions(annotation)) {
          const t = performance.now();
          const extraction = normalizeExtraction(asModelOutput(e));
          pageExtractionMs.push(elapsed(t));
          pages.push({ pageId: key, docType: extraction.doc_type, extraction });
        }
      } else {
        const inputs = await readPages(c, packRoot!);
        downloadMs = elapsed(started);
        const outcomes = await pool(inputs, Math.max(1, opts.concurrency ?? 4), async (page) => {
          const t = performance.now();
          const r = await extractLive(c.claim_id, page, effort);
          return { page, ...r, ms: elapsed(t) };
        });
        for (const o of outcomes) {
          pageExtractionMs.push(o.ms);
          calls.push(...o.calls.map(toCallRecord));
          if (o.extraction) pages.push({ pageId: o.page.key, docType: o.extraction.doc_type, extraction: o.extraction });
          else {
            unreadablePageIds.push(o.page.key);
            notes.push(`page ${o.page.key} failed: ${o.error}`);
          }
        }
      }

      const tAdj = performance.now();
      const member = members === "fixtures" ? fixtureMember(root, c, annotation) : c.policy_number ? await getPolicy(c.policy_number) : null;
      if (!member) notes.push("No member record; the engine will refuse to adjudicate.");
      const facts: ClaimFacts = {
        ...mergeExtractedPages({ id: c.claim_id, externalId: c.claim_id, claimType: c.claim_type, network: c.network }, pages),
        member,
        unreadablePageIds,
      };
      const fraud = await detectFraud(facts, { findPriorBills: async () => priors });
      const result = await adjudicate(facts, fraud);
      adjudicationMs = elapsed(tAdj);

      priors.push({
        claimId: c.claim_id,
        externalId: c.claim_id,
        hospital: facts.hospital.value,
        billNumber: facts.billNumber.value,
        admissionDate: facts.admissionDate.value,
        dischargeDate: facts.dischargeDate.value,
        totalBilledPaise: result.billedPaise,
      });

      runs.push({
        claim_id: c.claim_id,
        prediction: {
          status: "ready",
          decision: result.decision,
          payable_amount: result.payablePaise / 100,
          fields: hookFields(facts, result),
          fraud_flags: reportedFraudFlags(fraud),
          line_amounts: facts.lines.map((l) => l.amountPaise / 100),
          ruleset_version: result.rulesetVersion,
          error: null,
        },
        timings: { downloadMs, pageExtractionMs, adjudicationMs, totalMs: elapsed(started), source: "in_process" },
        calls,
        notes: [...notes, ...fraud.filter((f) => f.severity === "low").map((f) => `low-severity signal (not reported): ${f.type}`)],
      });
    } catch (err) {
      runs.push(fail(String(err)));
    }
    opts.onClaim?.(runs.at(-1)!, index, cases.length);
  }
  return runs;
}

export { EXTRACTION_MODEL, EXTRACTION_EFFORT };

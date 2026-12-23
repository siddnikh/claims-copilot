import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import { DECISIONS, FRAUD_FLAGS } from "@/lib/types";
import type { EvalCase } from "./types";

export const DEFAULT_GOLD_PATH = "data/gold/gold_set_20.json";
export const GOLD_FRAUD_FLAGS_PATH = "data/gold/fraud_flags.json";
export const DEFAULT_CASES_DIR = "evals/cases";
const CLAIMS_INDEX_PATH = "data/gold/claims_index.json";
const ANNOTATIONS_DIR = "data/gold/annotations";

// One row of the gold set, plus optional fields a change-request case may need.
export const CaseRowSchema = z.object({
  claim_id: z.string().min(1),
  decision: z.enum(DECISIONS),
  payable_amount: z.number().nonnegative(),
  patient_name: z.string(),
  admission_date: z.string(),
  discharge_date: z.string(),
  diagnosis: z.string(),
  total_billed: z.number().nonnegative(),
  reason: z.string().optional(),
  policy_clauses: z.array(z.string()).optional(),
  policy_number: z.string().optional(),
  claim_type: z.string().optional(),
  network: z.boolean().optional(),
  fraud_flags: z.array(z.enum(FRAUD_FLAGS)).optional(),
  annotation: z.string().optional(),
  files: z.array(z.string()).optional(),
  note: z.string().optional(),
});
export type CaseRow = z.infer<typeof CaseRowSchema>;

type AnnotationLite = {
  claim_id: string;
  policy_number?: string;
  files?: { file: string }[];
  bill?: { line_items?: { amount: number }[] };
};

export type CaseSource = { path: string; sha256: string; cases: number };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function readJson(root: string, path: string): { text: string; data: unknown } {
  const text = readFileSync(join(root, path), "utf8");
  try {
    return { text, data: JSON.parse(text) };
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${(err as Error).message}`);
  }
}

function parseRows(path: string, data: unknown): CaseRow[] {
  const parsed = z.array(CaseRowSchema).safeParse(data);
  if (!parsed.success) throw new Error(`${path} does not match the case shape:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function toCase(row: CaseRow, source: string, ctx: { root: string; fraudOverlay: Record<string, string[]>; claimsIndex: Map<string, { policy_number: string; files: string[] }> }): EvalCase {
  const annotationPath = row.annotation ?? (existsSync(join(ctx.root, ANNOTATIONS_DIR, `${row.claim_id}.json`)) ? `${ANNOTATIONS_DIR}/${row.claim_id}.json` : null);
  if (annotationPath && !existsSync(join(ctx.root, annotationPath))) throw new Error(`${source}: ${row.claim_id} names annotation ${annotationPath}, which does not exist`);
  const annotation = annotationPath ? (readJson(ctx.root, annotationPath).data as AnnotationLite) : null;
  const sourceClaim = annotation?.claim_id ?? row.claim_id;
  const indexed = ctx.claimsIndex.get(sourceClaim);
  const files =
    row.files ??
    (indexed?.files ?? [...new Set((annotation?.files ?? []).map((f) => f.file))]).map((f) => `${sourceClaim}/${f}`);
  return {
    claim_id: row.claim_id,
    source,
    policy_number: row.policy_number ?? annotation?.policy_number ?? indexed?.policy_number ?? null,
    claim_type: row.claim_type ?? "inpatient",
    network: row.network ?? true,
    expected: {
      decision: row.decision,
      payable_amount: row.payable_amount,
      fields: {
        patient_name: row.patient_name,
        admission_date: row.admission_date,
        discharge_date: row.discharge_date,
        diagnosis: row.diagnosis,
        total_billed: row.total_billed,
      },
      fraud_flags: (row.fraud_flags ?? ctx.fraudOverlay[row.claim_id] ?? []) as EvalCase["expected"]["fraud_flags"],
      line_amounts: annotation?.bill?.line_items ? annotation.bill.line_items.map((l) => l.amount) : null,
    },
    annotation_path: annotationPath,
    files,
    note: row.note ?? null,
  };
}

export type LoadedCases = { cases: EvalCase[]; gold: CaseSource; caseFiles: CaseSource[] };

// The gold set first, then every evals/cases/*.json in name order (files starting with "_" are skipped).
// Order matters: claims run one after another, so a duplicate-bill case must come after the claim it copies.
export function loadCases(opts: { root?: string; goldPath?: string; casesDir?: string | null } = {}): LoadedCases {
  const root = opts.root ?? process.cwd();
  const goldPath = opts.goldPath ?? DEFAULT_GOLD_PATH;
  const casesDir = opts.casesDir === undefined ? DEFAULT_CASES_DIR : opts.casesDir;

  const fraudOverlay = existsSync(join(root, GOLD_FRAUD_FLAGS_PATH))
    ? ((readJson(root, GOLD_FRAUD_FLAGS_PATH).data as { flags: Record<string, string[]> }).flags ?? {})
    : {};
  const claimsIndex = new Map(
    existsSync(join(root, CLAIMS_INDEX_PATH))
      ? (readJson(root, CLAIMS_INDEX_PATH).data as { claim_id: string; policy_number: string; files: string[] }[]).map((c) => [c.claim_id, c])
      : [],
  );
  const ctx = { root, fraudOverlay, claimsIndex };

  const goldJson = readJson(root, goldPath);
  const cases = parseRows(goldPath, goldJson.data).map((r) => toCase(r, goldPath, ctx));
  const gold: CaseSource = { path: goldPath, sha256: sha256(goldJson.text), cases: cases.length };

  const caseFiles: CaseSource[] = [];
  if (casesDir && existsSync(join(root, casesDir))) {
    const names = readdirSync(join(root, casesDir))
      .filter((f) => f.endsWith(".json") && !f.startsWith("_"))
      .sort();
    for (const name of names) {
      const path = relative(root, join(root, casesDir, name));
      const json = readJson(root, path);
      const rows = parseRows(path, json.data);
      cases.push(...rows.map((r) => toCase(r, path, ctx)));
      caseFiles.push({ path, sha256: sha256(json.text), cases: rows.length });
    }
  }

  const seen = new Set<string>();
  for (const c of cases) {
    if (seen.has(c.claim_id)) throw new Error(`claim_id ${c.claim_id} appears twice (${c.source}); every case needs a unique claim_id`);
    seen.add(c.claim_id);
  }
  return { cases, gold, caseFiles };
}

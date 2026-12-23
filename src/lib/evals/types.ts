import type { DecisionKind, FraudFlag } from "@/lib/types";
import type { EvalField, FieldValue } from "./normalize";

export type EvalMode = "fake" | "live" | "url";

export type Expected = {
  decision: DecisionKind;
  payable_amount: number;
  fields: Record<EvalField, string | number>;
  fraud_flags: FraudFlag[];
  // Rupee amounts of every bill line counted once; null when the case has no line annotation.
  line_amounts: number[] | null;
};

export type EvalCase = {
  claim_id: string;
  // Where the case came from: data/gold/gold_set_20.json or evals/cases/<file>.json.
  source: string;
  policy_number: string | null;
  claim_type: string;
  network: boolean;
  expected: Expected;
  // Repo-relative path of the hand annotation (fake mode replays it instead of reading pages).
  annotation_path: string | null;
  // Pack-relative paths under <pack>/claims/, e.g. "CLM002/scan_04.pdf", or absolute URLs.
  files: string[];
  note: string | null;
};

// What the system answered, in the grader hook's result shape plus the extra detail offline modes can see.
export type Prediction = {
  status: string;
  decision: string | null;
  payable_amount: number | null;
  fields: Record<EvalField, FieldValue>;
  fraud_flags: string[];
  line_amounts: number[] | null;
  ruleset_version: string | null;
  error: string | null;
};

export type CallRecord = {
  step: string;
  model: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  latencyMs: number;
  ok: boolean;
};

// Milliseconds per pipeline step for one claim; null when the mode cannot observe that step.
export type StepTimings = {
  downloadMs: number | null;
  pageExtractionMs: number[];
  adjudicationMs: number | null;
  totalMs: number | null;
  source: "in_process" | "database" | "client";
};

export type ClaimRun = {
  claim_id: string;
  prediction: Prediction;
  timings: StepTimings;
  // Null when cost is unknown (url mode without database access); [] means no model calls were made.
  calls: CallRecord[] | null;
  notes: string[];
};

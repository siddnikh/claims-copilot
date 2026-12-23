// The fixed set of status chips (UX spec 3.0). Every claim, everywhere, shows exactly one.
export type ClaimChip =
  | { kind: "queued" }
  | { kind: "reading"; done?: number; total?: number; progress?: number }
  | { kind: "ready" }
  | { kind: "needs_review" }
  | { kind: "awaiting_documents" }
  | { kind: "pending_signoff"; reason: "rejection" | "approval_limit" }
  | { kind: "sending_to_core" }
  | { kind: "core_retrying"; attempt: number }
  | { kind: "core_confirmed"; reference: string | null }
  | { kind: "core_mismatch" }
  | { kind: "failed"; error: string | null };

export type ClaimChipTone = "neutral" | "primary" | "warning" | "warning-outline" | "destructive" | "destructive-outline" | "success";

export type ClaimStatusInput = {
  status: "queued" | "processing" | "ready" | "failed";
  progress?: number | null;
  pages?: { done: number; total: number } | null;
  error?: string | null;
  decision?: "approve" | "partial" | "reject" | "query" | null;
  hasHighFraud?: boolean;
  failedPages?: number;
  workflowState?: "none" | "awaiting_documents" | "pending_signoff" | "referred" | null;
  signoffReason?: "rejection" | "approval_limit";
  // Set once an officer has decided.
  decidedAt?: Date | string | null;
  core?: {
    status: string;
    attempts: number;
    referenceNumber: string | null;
    reconciledAt: Date | string | null;
    mismatch: boolean;
  } | null;
};

export function deriveClaimChip(c: ClaimStatusInput): ClaimChip {
  if (c.status === "failed") return { kind: "failed", error: firstLine(c.error) };
  if (c.status === "queued") return { kind: "queued" };
  if (c.status === "processing") {
    return { kind: "reading", done: c.pages?.done, total: c.pages?.total, progress: c.progress ?? undefined };
  }
  if (c.workflowState === "pending_signoff") return { kind: "pending_signoff", reason: c.signoffReason ?? "rejection" };
  if (c.decidedAt) {
    const core = c.core;
    if (!core) return { kind: "sending_to_core" };
    if (core.reconciledAt) return core.mismatch ? { kind: "core_mismatch" } : { kind: "core_confirmed", reference: core.referenceNumber };
    if (core.status === "submitted") return { kind: "core_confirmed", reference: core.referenceNumber };
    if (core.status === "failed") return { kind: "failed", error: "Core system rejected the decision" };
    return core.attempts > 1 ? { kind: "core_retrying", attempt: core.attempts } : { kind: "sending_to_core" };
  }
  if (c.workflowState === "awaiting_documents") return { kind: "awaiting_documents" };
  if (c.decision === "query" || c.hasHighFraud || (c.failedPages ?? 0) > 0) return { kind: "needs_review" };
  return { kind: "ready" };
}

export function claimChipLabel(chip: ClaimChip): string {
  switch (chip.kind) {
    case "queued":
      return "Queued";
    case "reading":
      if (chip.total) return `Reading pages ${chip.done ?? 0} of ${chip.total}`;
      return "Reading pages";
    case "ready":
      return "Ready for review";
    case "needs_review":
      return "Needs review";
    case "awaiting_documents":
      return "Awaiting documents";
    case "pending_signoff":
      return chip.reason === "approval_limit" ? "Pending lead approval" : "Rejection pending sign-off";
    case "sending_to_core":
      return "Decided, sending to core";
    case "core_retrying":
      return `Core busy, retrying (attempt ${chip.attempt})`;
    case "core_confirmed":
      return chip.reference ? `Confirmed by core, ref ${chip.reference}` : "Confirmed by core";
    case "core_mismatch":
      return "Core mismatch";
    case "failed":
      return chip.error ? `Failed: ${chip.error}` : "Failed";
  }
}

export function claimChipTone(chip: ClaimChip): ClaimChipTone {
  switch (chip.kind) {
    case "ready":
      return "primary";
    case "needs_review":
      return "warning";
    case "awaiting_documents":
    case "core_retrying":
      return "warning-outline";
    case "pending_signoff":
      return "destructive-outline";
    case "core_mismatch":
    case "failed":
      return "destructive";
    case "core_confirmed":
      return "success";
    default:
      return "neutral";
  }
}

function firstLine(s: string | null | undefined): string | null {
  if (!s) return null;
  const line = s.split("\n")[0].trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

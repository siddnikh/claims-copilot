// Client-safe: the queue's tabs, filters and sorts, and how they live in the URL (UX spec 3.1).
import type { ClaimChip } from "@/lib/claim-status";
import type { Role } from "@/lib/auth/roles";

export const QUEUE_TABS = ["mine", "unassigned", "needs_review", "awaiting", "signoff", "processing", "decided"] as const;
export type QueueTab = (typeof QUEUE_TABS)[number];

export const TAB_LABEL: Record<QueueTab, string> = {
  mine: "My claims",
  unassigned: "Unassigned",
  needs_review: "Needs review",
  awaiting: "Awaiting documents",
  signoff: "Sign-off",
  processing: "Processing",
  decided: "Decided",
};

export const QUEUE_SORTS = ["sla", "billed", "received", "activity"] as const;
export type QueueSort = (typeof QUEUE_SORTS)[number];

export const SORT_LABEL: Record<QueueSort, string> = {
  sla: "SLA due, oldest first",
  billed: "Billed, highest first",
  received: "Received, newest first",
  activity: "Last activity",
};

export const DECIDED_RANGES = ["today", "7d", "30d"] as const;
export type DecidedRange = (typeof DECIDED_RANGES)[number];

export const DECIDED_RANGE_LABEL: Record<DecidedRange, string> = { today: "Today", "7d": "Last 7 days", "30d": "Last 30 days" };

export const FRAUD_TYPES = ["duplicate_bill", "impossible_dates", "total_mismatch", "name_age_mismatch"] as const;
export type FraudType = (typeof FRAUD_TYPES)[number];

export const FRAUD_LABEL: Record<string, string> = {
  duplicate_bill: "Duplicate bill",
  impossible_dates: "Impossible dates",
  total_mismatch: "Total doesn't match lines",
  name_age_mismatch: "Name or age mismatch",
};

export const STATUS_FILTERS = [
  "queued",
  "reading",
  "ready",
  "needs_review",
  "awaiting_documents",
  "pending_signoff",
  "sending_to_core",
  "core_retrying",
  "core_confirmed",
  "core_mismatch",
  "failed",
] as const satisfies readonly ClaimChip["kind"][];
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export const STATUS_FILTER_LABEL: Record<StatusFilter, string> = {
  queued: "Queued",
  reading: "Reading pages",
  ready: "Ready for review",
  needs_review: "Needs review",
  awaiting_documents: "Awaiting documents",
  pending_signoff: "Pending sign-off",
  sending_to_core: "Sending to core",
  core_retrying: "Core retrying",
  core_confirmed: "Confirmed by core",
  core_mismatch: "Core mismatch",
  failed: "Failed",
};

export const DECISIONS = ["approve", "partial", "reject", "query"] as const;
export type DecisionFilter = (typeof DECISIONS)[number];

export const PLANS = ["SMART", "FAMILY", "SENIOR"] as const;
export const PLAN_LABEL: Record<string, string> = { SMART: "Smart", FAMILY: "Family", SENIOR: "Senior" };

// KYC is required for payouts of ₹1 lakh or more (UX spec 2.1).
export const KYC_THRESHOLD_PAISE = 1_00_000 * 100;

export type QueueFilters = {
  q?: string;
  status?: StatusFilter;
  decision?: DecisionFilter;
  fraud?: FraudType;
  plan?: string;
  // "me", "none" or a user id.
  assignee?: string;
  network?: "yes" | "no";
  hardPages?: boolean;
  kyc?: boolean;
};

export type QueueParams = { tab: QueueTab; sort: QueueSort; range: DecidedRange; filters: QueueFilters };

type RawParams = Record<string, string | string[] | undefined> | URLSearchParams;

function pick(raw: RawParams, key: string): string | undefined {
  const v = raw instanceof URLSearchParams ? (raw.get(key) ?? undefined) : raw[key];
  const s = Array.isArray(v) ? v[0] : v;
  return s?.trim() ? s.trim() : undefined;
}

function oneOf<T extends string>(values: readonly T[], value: string | undefined): T | undefined {
  return value && (values as readonly string[]).includes(value) ? (value as T) : undefined;
}

export const defaultTab = (role: Role): QueueTab => (role === "officer" ? "mine" : "needs_review");

export function parseQueueParams(raw: RawParams, role: Role): QueueParams {
  const filters: QueueFilters = {
    q: pick(raw, "q")?.slice(0, 64),
    status: oneOf(STATUS_FILTERS, pick(raw, "status")),
    decision: oneOf(DECISIONS, pick(raw, "decision")),
    fraud: oneOf(FRAUD_TYPES, pick(raw, "fraud")),
    plan: oneOf(PLANS, pick(raw, "plan")?.toUpperCase()),
    assignee: pick(raw, "assignee")?.slice(0, 64),
    network: oneOf(["yes", "no"] as const, pick(raw, "network")),
    hardPages: pick(raw, "pages") === "hard" || undefined,
    kyc: pick(raw, "kyc") === "1" || undefined,
  };
  return {
    tab: oneOf(QUEUE_TABS, pick(raw, "tab")) ?? defaultTab(role),
    sort: oneOf(QUEUE_SORTS, pick(raw, "sort")) ?? "sla",
    range: oneOf(DECIDED_RANGES, pick(raw, "range")) ?? "today",
    filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined)) as QueueFilters,
  };
}

export function hasFilters(f: QueueFilters): boolean {
  return Object.keys(f).length > 0;
}

// Defaults are left out so a shared link stays short and still means the same view.
export function queueSearch(p: QueueParams, role: Role): string {
  const s = new URLSearchParams();
  if (p.tab !== defaultTab(role)) s.set("tab", p.tab);
  const f = p.filters;
  if (f.q) s.set("q", f.q);
  if (f.status) s.set("status", f.status);
  if (f.decision) s.set("decision", f.decision);
  if (f.fraud) s.set("fraud", f.fraud);
  if (f.plan) s.set("plan", f.plan);
  if (f.assignee) s.set("assignee", f.assignee);
  if (f.network) s.set("network", f.network);
  if (f.hardPages) s.set("pages", "hard");
  if (f.kyc) s.set("kyc", "1");
  if (p.sort !== "sla") s.set("sort", p.sort);
  if (p.tab === "decided" && p.range !== "today") s.set("range", p.range);
  const q = s.toString();
  return q ? `?${q}` : "";
}

export const queueHref = (p: QueueParams, role: Role) => `/claims${queueSearch(p, role)}`;

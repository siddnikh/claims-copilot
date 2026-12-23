import "server-only";
import { audit } from "@/lib/audit";
import { actorFor, type SessionUser } from "@/lib/auth/dal";
import { can } from "@/lib/auth/roles";
import { deriveClaimChip, type ClaimChip } from "@/lib/claim-status";
import { confidenceBand } from "@/lib/confidence";
import { db } from "@/lib/db";
import { TIME_ZONE } from "@/lib/format";
import {
  KYC_THRESHOLD_PAISE,
  QUEUE_TABS,
  type DecidedRange,
  type QueueFilters,
  type QueueParams,
  type QueueSort,
  type QueueTab,
} from "@/lib/claims/queue-params";
import type { Prisma } from "@/generated/prisma/client";

// Officers never see claims sent through the grader's test hook, nor rows left behind by automated tests.
export const HIDDEN_SOURCES = ["eval", "test"];
export const OFFICER_VISIBLE = { source: { notIn: HIDDEN_SOURCES } } satisfies Prisma.ClaimWhereInput;

// Where "Pick next claim" looks: ready, unclaimed, undecided, with no officer workflow in progress.
export const PICKABLE = {
  ...OFFICER_VISIBLE,
  status: "ready",
  assignedToId: null,
  decidedAt: null,
  workflowState: "none",
} satisfies Prisma.ClaimWhereInput;

// Days after a deficiency letter before a reminder goes out. A pilot assumption, not a regulatory number.
export const REMINDER_AFTER_DAYS = 7;

const DAY_MS = 86_400_000;
const ROW_LIMIT = 200;
const SCAN_LIMIT = 2_000;

const QUEUE_SELECT = {
  id: true,
  externalId: true,
  status: true,
  stage: true,
  progress: true,
  error: true,
  member: true,
  fields: true,
  network: true,
  totalBilledPaise: true,
  decision: true,
  payablePaise: true,
  officerDecision: true,
  officerPayablePaise: true,
  officerId: true,
  fraudFlags: true,
  workflowState: true,
  receivedAt: true,
  intimatedAt: true,
  decidedAt: true,
  updatedAt: true,
  assignedAt: true,
  assignedTo: { select: { id: true, name: true } },
  pages: { select: { status: true, confidence: true, handwritten: true, language: true } },
  fraudSignals: { select: { type: true, severity: true } },
  fieldsList: { where: { name: "hospital" }, select: { value: true }, take: 1 },
  coreSubmissions: {
    orderBy: { createdAt: "desc" },
    take: 1,
    select: { status: true, attempts: true, referenceNumber: true, reconciledAt: true, payablePaise: true, corePayablePaise: true },
  },
  officerActions: { orderBy: { createdAt: "desc" }, take: 1, select: { action: true, createdAt: true } },
} satisfies Prisma.ClaimSelect;

export type QueueRecord = Prisma.ClaimGetPayload<{ select: typeof QUEUE_SELECT }>;

export type QueueRow = {
  id: string;
  externalId: string;
  patientName: string | null;
  patientAge: number | null;
  patientGender: string | null;
  plan: string | null;
  sumInsuredPaise: number | null;
  hospital: string | null;
  network: boolean;
  billedPaise: number | null;
  decision: "approve" | "partial" | "reject" | "query" | null;
  payablePaise: number | null;
  officerDecision: "approve" | "partial" | "reject" | "query" | null;
  fraudTypes: string[];
  hasHighFraud: boolean;
  pagesTotal: number;
  pagesToCheck: number;
  lowConfidencePages: number;
  failedPages: number;
  hardPages: boolean;
  chip: ClaimChip;
  status: "queued" | "processing" | "ready" | "failed";
  workflowState: "none" | "awaiting_documents" | "pending_signoff" | "referred";
  error: string | null;
  assignee: { id: string; name: string } | null;
  assignedAt: string | null;
  officerId: string | null;
  receivedAt: string;
  intimatedAt: string | null;
  decidedAt: string | null;
  updatedAt: string;
  letterAt: string | null;
  reminderDueAt: string | null;
};

type MemberJson = { memberName?: unknown; age?: unknown; gender?: unknown; plan?: unknown; sumInsuredPaise?: unknown };
type FieldsJson = { patient_name?: unknown };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function isHindiOrOther(language: string | null) {
  if (!language) return false;
  const l = language.toLowerCase();
  return !(l === "en" || l === "english" || l.startsWith("en-"));
}

export function toQueueRow(c: QueueRecord): QueueRow {
  const member = (c.member ?? {}) as MemberJson;
  const fields = (c.fields ?? {}) as FieldsJson;
  const done = c.pages.filter((p) => p.status !== "pending");
  const failedPages = c.pages.filter((p) => p.status === "failed").length;
  const read = c.pages.filter((p) => p.status === "done");
  const bands = read.map((p) => confidenceBand(p));
  const hasHighFraud = c.fraudSignals.some((s) => s.severity === "high");
  const core = c.coreSubmissions[0];
  const workflowState = c.workflowState;
  const awaiting = workflowState === "awaiting_documents" ? c.officerActions[0] : undefined;

  const chip = deriveClaimChip({
    status: c.status,
    progress: c.progress,
    pages: c.pages.length ? { done: done.length, total: c.pages.length } : null,
    error: c.error,
    decision: c.decision,
    hasHighFraud,
    failedPages,
    workflowState,
    signoffReason: c.officerDecision === "reject" ? "rejection" : c.officerDecision ? "approval_limit" : "rejection",
    decidedAt: c.decidedAt,
    core: core
      ? {
          status: core.status,
          attempts: core.attempts,
          referenceNumber: core.referenceNumber,
          reconciledAt: core.reconciledAt,
          mismatch: core.corePayablePaise != null && core.corePayablePaise !== core.payablePaise,
        }
      : null,
  });

  return {
    id: c.id,
    externalId: c.externalId,
    patientName: str(fields.patient_name) ?? str(member.memberName),
    patientAge: num(member.age),
    patientGender: str(member.gender),
    plan: str(member.plan)?.toUpperCase() ?? null,
    sumInsuredPaise: num(member.sumInsuredPaise),
    hospital: c.fieldsList[0]?.value ?? null,
    network: c.network,
    billedPaise: c.totalBilledPaise,
    decision: c.decision,
    payablePaise: c.payablePaise,
    officerDecision: c.officerDecision,
    fraudTypes: [...new Set([...c.fraudFlags, ...c.fraudSignals.filter((s) => s.severity !== "low").map((s) => s.type)])],
    hasHighFraud,
    pagesTotal: c.pages.length,
    pagesToCheck: bands.filter((b) => b !== "high").length,
    lowConfidencePages: bands.filter((b) => b === "low").length,
    failedPages,
    hardPages: c.pages.some((p) => p.handwritten || isHindiOrOther(p.language)),
    chip,
    status: c.status,
    workflowState,
    error: c.error,
    assignee: c.assignedTo,
    assignedAt: iso(c.assignedAt),
    officerId: c.officerId,
    receivedAt: c.receivedAt.toISOString(),
    intimatedAt: iso(c.intimatedAt),
    decidedAt: iso(c.decidedAt),
    updatedAt: c.updatedAt.toISOString(),
    letterAt: iso(awaiting?.createdAt),
    reminderDueAt: awaiting ? new Date(awaiting.createdAt.getTime() + REMINDER_AFTER_DAYS * DAY_MS).toISOString() : null,
  };
}

const isDecided = (r: QueueRow) => r.decidedAt !== null && r.workflowState !== "pending_signoff";

// Which tabs a row belongs to for this viewer. A claim can be in more than one (a failed claim is both
// "Processing" and "Needs review").
export function tabsOf(r: QueueRow, viewer: { id: string; role: SessionUser["role"] }): QueueTab[] {
  const tabs: QueueTab[] = [];
  const open = r.decidedAt === null;
  const untouched = open && r.workflowState === "none";
  if (r.assignee?.id === viewer.id && !isDecided(r)) tabs.push("mine");
  if (r.status === "ready" && untouched && !r.assignee) tabs.push("unassigned");
  const needsLook = r.decision === "query" || r.hasHighFraud || r.failedPages > 0 || r.lowConfidencePages > 0;
  if (r.status === "failed" || (r.status === "ready" && untouched && needsLook)) tabs.push("needs_review");
  if (r.workflowState === "awaiting_documents" && open) tabs.push("awaiting");
  if (r.workflowState === "pending_signoff") {
    const own = r.assignee?.id === viewer.id || r.officerId === viewer.id;
    if (can(viewer.role, "claims.signoff") || viewer.role === "admin" || own) tabs.push("signoff");
  }
  if (r.status === "queued" || r.status === "processing" || r.status === "failed") tabs.push("processing");
  if (isDecided(r)) tabs.push("decided");
  return tabs;
}

export function matchesFilters(r: QueueRow, f: QueueFilters, viewerId: string): boolean {
  if (f.q) {
    const q = f.q.toLowerCase();
    if (!r.externalId.toLowerCase().includes(q) && !(r.patientName ?? "").toLowerCase().includes(q)) return false;
  }
  if (f.status && r.chip.kind !== f.status) return false;
  if (f.decision && r.decision !== f.decision) return false;
  if (f.fraud && !r.fraudTypes.includes(f.fraud)) return false;
  if (f.plan && r.plan !== f.plan) return false;
  if (f.assignee) {
    const id = r.assignee?.id ?? null;
    if (f.assignee === "none" ? id !== null : id !== (f.assignee === "me" ? viewerId : f.assignee)) return false;
  }
  if (f.network && r.network !== (f.network === "yes")) return false;
  if (f.hardPages && !r.hardPages) return false;
  if (f.kyc && (r.billedPaise ?? 0) < KYC_THRESHOLD_PAISE) return false;
  return true;
}

const time = (s: string | null) => (s ? Date.parse(s) : 0);

export function compareRows(sort: QueueSort, tab: QueueTab) {
  return (a: QueueRow, b: QueueRow) => {
    let primary = 0;
    if (sort === "billed") primary = (b.billedPaise ?? -1) - (a.billedPaise ?? -1);
    else if (sort === "received") primary = time(b.receivedAt) - time(a.receivedAt);
    else if (sort === "activity") primary = time(b.updatedAt) - time(a.updatedAt);
    else if (tab === "decided") primary = time(b.decidedAt) - time(a.decidedAt);
    return primary || time(a.receivedAt) - time(b.receivedAt) || a.externalId.localeCompare(b.externalId);
  };
}

// Midnight in India today, or N days before it.
export function decidedSince(range: DecidedRange, now: Date): Date {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const midnight = new Date(`${ymd}T00:00:00+05:30`);
  const days = range === "today" ? 0 : range === "7d" ? 6 : 29;
  return new Date(midnight.getTime() - days * DAY_MS);
}

export type Assignee = { id: string; name: string; role: SessionUser["role"] };

export type QueueResult = {
  rows: QueueRow[];
  total: number;
  limited: boolean;
  counts: Record<QueueTab, number>;
  // Claims still being read, for the "Pick next" toast.
  processing: number;
  assignees: Assignee[];
  generatedAt: string;
};

export async function loadQueue(viewer: Pick<SessionUser, "id" | "role">, params: QueueParams, now = new Date()): Promise<QueueResult> {
  const since = decidedSince(params.range, now);
  const [records, assignees] = await Promise.all([
    db.claim.findMany({
      where: {
        ...OFFICER_VISIBLE,
        OR: [{ decidedAt: null }, { decidedAt: { gte: since } }, { workflowState: "pending_signoff" }],
      },
      select: QUEUE_SELECT,
      orderBy: { receivedAt: "asc" },
      take: SCAN_LIMIT,
    }),
    activeAssignees(),
  ]);
  const all = records.map(toQueueRow);
  const counts = Object.fromEntries(QUEUE_TABS.map((t) => [t, 0])) as Record<QueueTab, number>;
  const inTab: QueueRow[] = [];
  for (const row of all) {
    const tabs = tabsOf(row, viewer);
    for (const t of tabs) counts[t]++;
    if (tabs.includes(params.tab)) inTab.push(row);
  }
  const filtered = inTab.filter((r) => matchesFilters(r, params.filters, viewer.id)).sort(compareRows(params.sort, params.tab));
  return {
    rows: filtered.slice(0, ROW_LIMIT),
    total: filtered.length,
    limited: filtered.length > ROW_LIMIT,
    counts,
    processing: all.filter((r) => r.status === "queued" || r.status === "processing").length,
    assignees,
    generatedAt: now.toISOString(),
  };
}

export async function activeAssignees(): Promise<Assignee[]> {
  return db.user.findMany({
    where: { active: true, passwordHash: { not: null }, role: { in: ["officer", "team_lead"] } },
    select: { id: true, name: true, role: true },
    orderBy: { name: "asc" },
  });
}

// ---------- Assignment (UX spec 3.1: pull with soft locks) ----------

export class AssignError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const PICK_ATTEMPTS = 5;

export type PickResult = { claim: { id: string; externalId: string } | null; processing: number };

// The conditional updateMany is the lock: of two officers racing for one claim, exactly one update matches.
// The loser moves on to the next candidate instead of failing.
export async function pickNext(user: Pick<SessionUser, "id">): Promise<PickResult> {
  const tried = new Set<string>();
  for (let attempt = 0; attempt < PICK_ATTEMPTS; attempt++) {
    const candidates = await db.claim.findMany({
      where: { ...PICKABLE, id: { notIn: [...tried] } },
      orderBy: [{ receivedAt: "asc" }, { externalId: "asc" }],
      select: { id: true, externalId: true },
      take: 5,
    });
    if (candidates.length === 0) break;
    for (const c of candidates) {
      tried.add(c.id);
      const now = new Date();
      const won = await db.claim.updateMany({ where: { ...PICKABLE, id: c.id }, data: { assignedToId: user.id, assignedAt: now } });
      if (won.count === 1) {
        await audit(c.id, actorFor(user), "claim.assigned", { from: null, to: user.id, mode: "pick_next" });
        return { claim: c, processing: 0 };
      }
    }
  }
  const processing = await db.claim.count({ where: { ...OFFICER_VISIBLE, status: { in: ["queued", "processing"] } } });
  return { claim: null, processing };
}

// "Assign to me" on an unassigned claim. Never takes a claim from someone else.
export async function assignToSelf(user: Pick<SessionUser, "id">, claimId: string) {
  const won = await db.claim.updateMany({
    where: { ...OFFICER_VISIBLE, id: claimId, assignedToId: null, decidedAt: null },
    data: { assignedToId: user.id, assignedAt: new Date() },
  });
  if (won.count === 1) {
    await audit(claimId, actorFor(user), "claim.assigned", { from: null, to: user.id, mode: "self" });
    return;
  }
  const claim = await db.claim.findFirst({
    where: { ...OFFICER_VISIBLE, id: claimId },
    select: { decidedAt: true, assignedToId: true, assignedTo: { select: { name: true } } },
  });
  if (!claim) throw new AssignError("Claim not found.", 404);
  if (claim.assignedToId === user.id) return;
  if (claim.decidedAt) throw new AssignError("This claim has already been decided.", 409);
  throw new AssignError(`${claim.assignedTo?.name ?? "Someone else"} is already working on this claim.`, 409);
}

// Hands the claim back to the unassigned pool. Only the current assignee can do this.
export async function releaseClaim(user: Pick<SessionUser, "id">, claimId: string) {
  const done = await db.claim.updateMany({
    where: { ...OFFICER_VISIBLE, id: claimId, assignedToId: user.id, decidedAt: null },
    data: { assignedToId: null, assignedAt: null },
  });
  if (done.count === 0) throw new AssignError("This claim is not assigned to you.", 409);
  await audit(claimId, actorFor(user), "claim.assigned", { from: user.id, to: null, mode: "release" });
}

export type ReassignResult = { assigned: string[]; skipped: { id: string; externalId: string | null; reason: string }[] };

// Leads: assign or reassign several claims at once; assigneeId null makes them unassigned.
export async function reassignClaims(lead: Pick<SessionUser, "id">, claimIds: string[], assigneeId: string | null): Promise<ReassignResult> {
  if (assigneeId) {
    const target = await db.user.findFirst({
      where: { id: assigneeId, active: true, passwordHash: { not: null }, role: { in: ["officer", "team_lead"] } },
      select: { id: true },
    });
    if (!target) throw new AssignError("That person can't take claims: they are not an active officer or team lead.");
  }
  const result: ReassignResult = { assigned: [], skipped: [] };
  for (const id of [...new Set(claimIds)]) {
    const claim = await db.claim.findFirst({ where: { ...OFFICER_VISIBLE, id }, select: { externalId: true, assignedToId: true, decidedAt: true } });
    if (!claim) {
      result.skipped.push({ id, externalId: null, reason: "not found" });
      continue;
    }
    if (claim.decidedAt) {
      result.skipped.push({ id, externalId: claim.externalId, reason: "already decided" });
      continue;
    }
    if (claim.assignedToId === assigneeId) {
      result.assigned.push(id);
      continue;
    }
    // Conditional on the assignee we read, so the audit row's "from" is always the person who lost the claim.
    const moved = await db.claim.updateMany({
      where: { id, assignedToId: claim.assignedToId, decidedAt: null },
      data: { assignedToId: assigneeId, assignedAt: assigneeId ? new Date() : null },
    });
    if (moved.count === 0) {
      result.skipped.push({ id, externalId: claim.externalId, reason: "changed while you were assigning it; try again" });
      continue;
    }
    await audit(id, actorFor(lead), "claim.assigned", { from: claim.assignedToId, to: assigneeId, mode: "lead" });
    result.assigned.push(id);
  }
  return result;
}

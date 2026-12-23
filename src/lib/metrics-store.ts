import "server-only";
import { db } from "@/lib/db";
import { can } from "@/lib/auth/roles";
import type { SessionUser } from "@/lib/auth/dal";
import type { Prisma } from "@/generated/prisma/client";
import {
  computeMetrics,
  resolveRange,
  type MetricClaim,
  type MetricLlmCall,
  type Metrics,
  type MetricsQuery,
  type MetricsRange,
} from "@/lib/metrics";

const num = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// Both are configuration, shown next to the figures they produce.
export const metricsConfig = () => ({
  usdInr: num(process.env.USD_INR_RATE, 85),
  bankRatePercent: num(process.env.BANK_RATE_PERCENT, 5.5),
});

// Officers only ever see their own decisions; leads and admins see the team and may filter by officer.
export function scopeQuery(q: MetricsQuery, user: Pick<SessionUser, "id" | "role">): MetricsQuery & { team: boolean } {
  const team = can(user.role, "metrics.team");
  return { ...q, officer: team ? q.officer : user.id, team };
}

export async function loadMetricClaims(q: MetricsQuery, range: MetricsRange): Promise<MetricClaim[]> {
  const prevFrom = new Date(range.from.getTime() - (range.to.getTime() - range.from.getTime()));
  const filters: Prisma.ClaimWhereInput[] = [{ OR: [{ decidedAt: { gte: prevFrom, lt: range.to } }, { decidedAt: null }] }];
  if (q.officer) filters.push({ OR: [{ officerId: q.officer }, { officerId: null, assignedToId: q.officer }] });
  if (q.plan) filters.push({ member: { path: ["plan"], equals: q.plan } });

  const rows = await db.claim.findMany({
    where: { AND: filters },
    select: {
      id: true,
      externalId: true,
      member: true,
      source: true,
      officerId: true,
      assignedToId: true,
      receivedAt: true,
      intimatedAt: true,
      readyAt: true,
      decidedAt: true,
      decision: true,
      payablePaise: true,
      officerDecision: true,
      officerPayablePaise: true,
      totalBilledPaise: true,
      coreSubmissions: { where: { reconciledAt: { not: null } }, orderBy: { reconciledAt: "asc" }, take: 1, select: { reconciledAt: true } },
      officerActions: { where: { action: "override" }, orderBy: { createdAt: "desc" }, take: 1, select: { reasonCategory: true } },
      auditEvents: { where: { type: "claim.opened" }, orderBy: { createdAt: "asc" }, take: 1, select: { createdAt: true } },
      llmCalls: { select: { costUsd: true } },
    },
    orderBy: { receivedAt: "asc" },
  });

  return rows.map((r) => {
    const plan = r.member && typeof r.member === "object" && !Array.isArray(r.member) ? (r.member as { plan?: unknown }).plan : null;
    return {
      id: r.id,
      externalId: r.externalId,
      plan: typeof plan === "string" ? plan : null,
      source: r.source,
      officerId: r.officerId,
      assignedToId: r.assignedToId,
      receivedAt: r.receivedAt,
      intimatedAt: r.intimatedAt,
      readyAt: r.readyAt,
      firstOpenedAt: r.auditEvents[0]?.createdAt ?? null,
      decidedAt: r.decidedAt,
      confirmedAt: r.coreSubmissions[0]?.reconciledAt ?? null,
      copilotDecision: r.decision,
      copilotPayablePaise: r.payablePaise,
      officerDecision: r.officerDecision,
      officerPayablePaise: r.officerPayablePaise,
      billedPaise: r.totalBilledPaise,
      overrideReason: r.officerActions[0]?.reasonCategory ?? null,
      costUsd: r.llmCalls.reduce((s, c) => s + c.costUsd, 0),
    };
  });
}

async function loadLlmCalls(claimIds: string[], range: MetricsRange): Promise<MetricLlmCall[]> {
  if (claimIds.length === 0) return [];
  return db.llmCall.findMany({
    where: { claimId: { in: claimIds }, createdAt: { gte: range.from, lt: range.to } },
    select: { claimId: true, step: true, latencyMs: true, costUsd: true, ok: true, createdAt: true },
  });
}

export type MetricsResult = { metrics: Metrics; claims: MetricClaim[]; range: MetricsRange };

export async function getMetrics(q: MetricsQuery, now = new Date()): Promise<MetricsResult> {
  const range = resolveRange(q, now);
  const claims = await loadMetricClaims(q, range);
  const calls = await loadLlmCalls(claims.map((c) => c.id), range);
  return { metrics: computeMetrics(claims, calls, { range, now, ...metricsConfig() }), claims, range };
}

export async function officerNames(): Promise<Map<string, string>> {
  const users = await db.user.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } });
  return new Map(users.map((u) => [u.id, u.name]));
}

export async function deciderOptions(): Promise<{ id: string; name: string }[]> {
  return db.user.findMany({ where: { role: { in: ["officer", "team_lead"] } }, select: { id: true, name: true }, orderBy: { name: "asc" } });
}

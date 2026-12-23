import "server-only";
import { db } from "@/lib/db";
import { actorLabel, AUDIT_PAGE_SIZE, auditSentence, type AuditQuery, type AuditRow } from "@/lib/audit-log";
import type { Prisma } from "@/generated/prisma/client";

const DAY_MS = 86_400_000;
const istMidnight = (day: string) => new Date(`${day}T00:00:00+05:30`);

export function auditWhere(q: AuditQuery): Prisma.AuditEventWhereInput {
  const and: Prisma.AuditEventWhereInput[] = [];
  if (q.actor) and.push({ actor: q.actor });
  if (q.type) and.push(q.type.endsWith(".") ? { type: { startsWith: q.type } } : { type: q.type });
  if (q.claim) and.push({ claim: { OR: [{ id: q.claim }, { externalId: q.claim }] } });
  if (q.from) and.push({ createdAt: { gte: istMidnight(q.from) } });
  if (q.to) and.push({ createdAt: { lt: new Date(istMidnight(q.to).getTime() + DAY_MS) } });
  return { AND: and };
}

export async function userNames(): Promise<Map<string, string>> {
  const users = await db.user.findMany({ select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

// Newest first, by chain position; `cursor` is the seq to continue below.
export async function listAuditRows(q: AuditQuery, limit = AUDIT_PAGE_SIZE): Promise<{ rows: AuditRow[]; nextCursor: number | null }> {
  const where = auditWhere(q);
  const events = await db.auditEvent.findMany({
    where: q.cursor ? { AND: [where, { seq: { lt: q.cursor } }] } : where,
    orderBy: { seq: "desc" },
    take: limit + 1,
    select: { id: true, seq: true, createdAt: true, actor: true, type: true, payload: true, hash: true, claimId: true, claim: { select: { externalId: true } } },
  });
  const names = await userNames();
  const page = events.slice(0, limit);
  return {
    rows: page.map((e) => ({
      id: e.id,
      seq: e.seq,
      createdAt: e.createdAt.toISOString(),
      actor: e.actor,
      actorName: actorLabel(e.actor, names),
      type: e.type,
      sentence: auditSentence(e.type, e.payload),
      claimId: e.claimId,
      claimRef: e.claim?.externalId ?? null,
      payload: e.payload,
      hash: e.hash,
    })),
    nextCursor: events.length > limit ? page[page.length - 1].seq : null,
  };
}

export async function auditActors(): Promise<{ value: string; label: string }[]> {
  const names = await userNames();
  return [
    { value: "system", label: "System" },
    { value: "core", label: "Core system" },
    { value: "llm", label: "Model" },
    ...[...names.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => ({ value: `officer:${id}`, label: name })),
  ];
}

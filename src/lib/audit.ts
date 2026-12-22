import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

export type Actor = "system" | "llm" | "core" | `officer:${string}`;

export async function audit(claimId: string | null, actor: Actor, type: string, payload: Prisma.InputJsonValue = {}) {
  await db.auditEvent.create({ data: { claimId, actor, type, payload } });
}

import { db } from "@/lib/db";

export const SIGN_IN_WINDOW_MS = 15 * 60_000;
export const MAX_FAILURES_PER_EMAIL = 5;
// Higher than per-email: an office of officers can share one NAT address.
export const MAX_FAILURES_PER_IP = 20;

// Counts recent auth.failed audit events, so the limit lives in Postgres with no extra table.
export async function signInBlocked(email: string, ip: string | null): Promise<boolean> {
  const since = new Date(Date.now() - SIGN_IN_WINDOW_MS);
  const byEmail = await db.auditEvent.count({ where: { type: "auth.failed", createdAt: { gte: since }, payload: { path: ["email"], equals: email } } });
  if (byEmail >= MAX_FAILURES_PER_EMAIL) return true;
  if (!ip) return false;
  const byIp = await db.auditEvent.count({ where: { type: "auth.failed", createdAt: { gte: since }, payload: { path: ["ip"], equals: ip } } });
  return byIp >= MAX_FAILURES_PER_IP;
}

export function clientIp(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim() || null;
  return request.headers.get("x-real-ip");
}

import { z } from "zod";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { sameOrigin } from "@/lib/auth/dal";
import { verifyPassword } from "@/lib/auth/password";
import { clientIp, signInBlocked } from "@/lib/auth/rate-limit";
import { startSession } from "@/lib/auth/session";
import { fail, ok, readJson } from "@/lib/http";

const Body = z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().min(1).max(256) });

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, "Request came from another site.");
  const body = await readJson(request, Body);
  if (body.response) return body.response;
  const { email, password } = body.data;
  const ip = clientIp(request);

  if (await signInBlocked(email, ip)) {
    return fail(429, "Too many failed attempts. Wait 15 minutes, or ask your admin for a new invite link.");
  }
  const user = await db.user.findUnique({ where: { email } });
  const valid = await verifyPassword(user?.passwordHash ?? null, password);
  if (!user || !valid || !user.active) {
    await audit(null, "system", "auth.failed", { email, ip, userId: user?.id ?? null });
    return fail(401, "Email or password is wrong.");
  }
  await db.user.update({ where: { id: user.id }, data: { lastSignInAt: new Date(), lastActiveAt: new Date() } });
  await startSession(user);
  await audit(null, `officer:${user.id}`, "auth.signed_in", { ip });
  return ok({ ok: true });
}

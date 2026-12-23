import { z } from "zod";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { actorFor, authorize } from "@/lib/auth/dal";
import { hashPassword, passwordProblem, verifyPassword } from "@/lib/auth/password";
import { startSession } from "@/lib/auth/session";
import { fail, ok, readJson } from "@/lib/http";

const Body = z.object({ currentPassword: z.string().max(256), newPassword: z.string().max(256) });

// Changing the password ends every other session; this one is re-issued.
export async function POST(request: Request) {
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  const body = await readJson(request, Body);
  if (body.response) return body.response;
  const row = await db.user.findUniqueOrThrow({ where: { id: auth.user.id } });
  if (!(await verifyPassword(row.passwordHash, body.data.currentPassword))) return fail(400, "Current password is wrong.");
  const problem = passwordProblem(body.data.newPassword);
  if (problem) return fail(400, problem);
  const updated = await db.user.update({
    where: { id: row.id },
    data: { passwordHash: await hashPassword(body.data.newPassword), sessionVersion: { increment: 1 } },
  });
  await startSession(updated);
  await audit(null, actorFor(updated), "auth.password_changed", {});
  return ok({ ok: true });
}

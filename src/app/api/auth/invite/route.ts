import { z } from "zod";
import { sameOrigin } from "@/lib/auth/dal";
import { startSession } from "@/lib/auth/session";
import { fail, ok, readJson } from "@/lib/http";
import { acceptInvite, UserError } from "@/lib/users";

const Body = z.object({ token: z.string().min(20).max(200), password: z.string().max(256) });

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, "Request came from another site.");
  const body = await readJson(request, Body);
  if (body.response) return body.response;
  try {
    const user = await acceptInvite(body.data.token, body.data.password);
    await startSession(user);
    return ok({ ok: true });
  } catch (e) {
    if (e instanceof UserError) return fail(e.status, e.message);
    throw e;
  }
}

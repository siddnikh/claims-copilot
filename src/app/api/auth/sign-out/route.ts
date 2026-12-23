import { audit } from "@/lib/audit";
import { sameOrigin } from "@/lib/auth/dal";
import { clearSession, readSession } from "@/lib/auth/session";
import { fail, ok } from "@/lib/http";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, "Request came from another site.");
  const opened = await readSession();
  const reason = new URL(request.url).searchParams.get("reason") === "idle" ? "idle" : "user";
  await clearSession();
  if (opened) await audit(null, `officer:${opened.payload.userId}`, "auth.signed_out", { reason });
  return ok({ ok: true });
}

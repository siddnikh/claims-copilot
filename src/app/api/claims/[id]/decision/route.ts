import { authorize } from "@/lib/auth/dal";
import { fail, ok, readJson } from "@/lib/http";
import { applyDecision, DecisionError, DecisionRequestSchema } from "@/lib/claims/decisions";

// Approve, override, sign-off, return, undo, reopen, query, refer and signal review. Each writes an OfficerAction
// and an AuditEvent; decisions in force are pushed to the core after the undo window.
export async function POST(request: Request, ctx: RouteContext<"/api/claims/[id]/decision">) {
  const auth = await authorize(request, { capability: "claims.view" });
  if (auth.response) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson(request, DecisionRequestSchema);
  if (body.response) return body.response;
  try {
    return ok(await applyDecision(id, auth.user, body.data));
  } catch (e) {
    if (e instanceof DecisionError) return fail(e.status, e.message);
    throw e;
  }
}

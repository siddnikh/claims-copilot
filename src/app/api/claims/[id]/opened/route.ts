import { authorize } from "@/lib/auth/dal";
import { fail, ok } from "@/lib/http";
import { DecisionError, recordOpened } from "@/lib/claims/decisions";

export async function POST(request: Request, ctx: RouteContext<"/api/claims/[id]/opened">) {
  const auth = await authorize(request, { capability: "claims.view" });
  if (auth.response) return auth.response;
  const { id } = await ctx.params;
  try {
    return ok({ recorded: await recordOpened(id, auth.user) });
  } catch (e) {
    if (e instanceof DecisionError) return fail(e.status, e.message);
    throw e;
  }
}

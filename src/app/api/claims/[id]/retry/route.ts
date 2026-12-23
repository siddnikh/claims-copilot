import { authorize } from "@/lib/auth/dal";
import { IntakeError, retryClaim } from "@/lib/claims/intake";

export async function POST(request: Request, ctx: RouteContext<"/api/claims/[id]/retry">) {
  const auth = await authorize(request, { capability: "claims.retry" });
  if (auth.response) return auth.response;
  const { id } = await ctx.params;
  try {
    return Response.json(await retryClaim(id, auth.user), { status: 202, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (err instanceof IntakeError) return Response.json({ error: err.message }, { status: err.status, headers: { "Cache-Control": "no-store" } });
    throw err;
  }
}

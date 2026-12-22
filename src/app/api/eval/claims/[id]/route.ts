import { db } from "@/lib/db";
import { evalHookEnabled, evalStatus } from "@/lib/evals/hook";

export async function GET(_request: Request, ctx: RouteContext<"/api/eval/claims/[id]">) {
  if (!evalHookEnabled()) return new Response("Not found", { status: 404 });
  const { id } = await ctx.params;
  const claim = await db.claim.findUnique({ where: { externalId: decodeURIComponent(id) } });
  if (!claim) return Response.json({ status: "failed", result: null, error: "unknown claim" }, { status: 404 });
  return Response.json(evalStatus(claim));
}

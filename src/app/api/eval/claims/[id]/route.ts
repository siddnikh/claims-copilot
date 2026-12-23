import { db } from "@/lib/db";
import { evalHookEnabled, evalStatus, STATUS_SELECT, statusAccessAllowed } from "@/lib/evals/hook";

const unknownClaim = () => Response.json({ status: "failed", result: null, error: "unknown claim" }, { status: 404 });

export async function GET(request: Request, ctx: RouteContext<"/api/eval/claims/[id]">) {
  if (!evalHookEnabled()) return new Response("Not found", { status: 404 });
  // Next has already decoded the segment; decoding again breaks ids containing "%".
  const { id } = await ctx.params;
  const claim = await db.claim.findUnique({ where: { externalId: id }, select: STATUS_SELECT });
  // Officer claims and claims without a valid capability look exactly like unknown ones, so ids cannot be probed.
  if (!claim || claim.source !== "eval") return unknownClaim();
  if (!statusAccessAllowed(claim.id, new URL(request.url).searchParams.get("t"))) return unknownClaim();
  return Response.json(evalStatus(claim));
}

import { z } from "zod";
import { authorize } from "@/lib/auth/dal";
import { can } from "@/lib/auth/roles";
import { AssignError, assignToSelf, pickNext, reassignClaims, releaseClaim } from "@/lib/claims/queue";

const noStore = { "Cache-Control": "no-store" };

const Body = z.discriminatedUnion("action", [
  // The oldest ready, unassigned claim, assigned to the caller.
  z.object({ action: z.literal("pick") }),
  // One unassigned claim, to the caller.
  z.object({ action: z.literal("claim"), claimId: z.string().min(1) }),
  // Give a claim of yours back to the unassigned pool.
  z.object({ action: z.literal("release"), claimId: z.string().min(1) }),
  // Leads: assign or reassign; assigneeId null unassigns.
  z.object({ action: z.literal("assign"), claimIds: z.array(z.string().min(1)).min(1).max(200), assigneeId: z.string().min(1).nullable() }),
]);

export async function POST(request: Request) {
  const auth = await authorize(request, { capability: "claims.view" });
  if (auth.response) return auth.response;
  const user = auth.user;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Unknown assignment request." }, { status: 400, headers: noStore });
  const body = parsed.data;

  const needed = body.action === "assign" ? "claims.reassign" : "claims.pick";
  if (!can(user.role, needed)) return Response.json({ error: "Your role does not allow this." }, { status: 403, headers: noStore });

  try {
    switch (body.action) {
      case "pick":
        return Response.json(await pickNext(user), { headers: noStore });
      case "claim":
        await assignToSelf(user, body.claimId);
        return Response.json({ ok: true }, { headers: noStore });
      case "release":
        await releaseClaim(user, body.claimId);
        return Response.json({ ok: true }, { headers: noStore });
      case "assign":
        return Response.json(await reassignClaims(user, body.claimIds, body.assigneeId), { headers: noStore });
    }
  } catch (err) {
    if (err instanceof AssignError) return Response.json({ error: err.message }, { status: err.status, headers: noStore });
    throw err;
  }
}

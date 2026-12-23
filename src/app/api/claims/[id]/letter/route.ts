import { z } from "zod";
import { authorize } from "@/lib/auth/dal";
import { fail, ok, readJson } from "@/lib/http";
import { buildClaimQueryLetter, buildClaimSettlementLetter } from "@/lib/claims/letters";

const Body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("settlement") }),
  z.object({
    kind: z.literal("query"),
    recipient: z.enum(["hospital", "member"]),
    items: z.array(z.string().trim().min(1).max(300)).max(30),
    memberOwnDocuments: z.boolean().default(false),
  }),
]);

// Preview of the member letter. Nothing is sent: the pilot copies or downloads it into Starr's existing channel.
export async function POST(request: Request, ctx: RouteContext<"/api/claims/[id]/letter">) {
  const auth = await authorize(request, { capability: "claims.view" });
  if (auth.response) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson(request, Body);
  if (body.response) return body.response;
  const result =
    body.data.kind === "settlement"
      ? await buildClaimSettlementLetter(id, auth.user.name)
      : await buildClaimQueryLetter(id, auth.user.name, body.data);
  return result.ok ? ok({ letter: result.letter }) : fail(422, result.error);
}

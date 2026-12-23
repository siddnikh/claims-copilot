import { actorFor, authorize } from "@/lib/auth/dal";
import { fail, ok, publicBaseUrl } from "@/lib/http";
import { reissueInvite, UserError } from "@/lib/users";

// New invite link; the old link, the old password and all open sessions stop working.
export async function POST(request: Request, ctx: RouteContext<"/api/users/[id]/invite">) {
  const auth = await authorize(request, { capability: "users.manage" });
  if (auth.response) return auth.response;
  const { id } = await ctx.params;
  if (id === auth.user.id) return fail(400, "Change your own password from your account page.");
  try {
    return ok({ invite: await reissueInvite(id, actorFor(auth.user), publicBaseUrl(request)) });
  } catch (e) {
    if (e instanceof UserError) return fail(e.status, e.message);
    throw e;
  }
}

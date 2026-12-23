import { actorFor, authorize } from "@/lib/auth/dal";
import { fail, ok, readJson } from "@/lib/http";
import { updateUser, UserError, UserPatchSchema } from "@/lib/users";

export async function PATCH(request: Request, ctx: RouteContext<"/api/users/[id]">) {
  const auth = await authorize(request, { capability: "users.manage" });
  if (auth.response) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson(request, UserPatchSchema);
  if (body.response) return body.response;
  try {
    return ok({ user: await updateUser(id, body.data, actorFor(auth.user), auth.user.id) });
  } catch (e) {
    if (e instanceof UserError) return fail(e.status, e.message);
    throw e;
  }
}

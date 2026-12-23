import { actorFor, authorize } from "@/lib/auth/dal";
import { fail, ok, publicBaseUrl, readJson } from "@/lib/http";
import { createUsers, listUsers, NewUsersSchema, UserError } from "@/lib/users";

export async function GET(request: Request) {
  const auth = await authorize(request, { capability: "users.manage" });
  if (auth.response) return auth.response;
  return ok({ users: await listUsers() });
}

export async function POST(request: Request) {
  const auth = await authorize(request, { capability: "users.manage" });
  if (auth.response) return auth.response;
  const body = await readJson(request, NewUsersSchema);
  if (body.response) return body.response;
  try {
    return ok({ invites: await createUsers(body.data, actorFor(auth.user), publicBaseUrl(request)) }, 201);
  } catch (e) {
    if (e instanceof UserError) return fail(e.status, e.message);
    throw e;
  }
}

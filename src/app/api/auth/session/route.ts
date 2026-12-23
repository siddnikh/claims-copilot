import { db } from "@/lib/db";
import { authorize } from "@/lib/auth/dal";
import { writeSession } from "@/lib/auth/session";
import { ok } from "@/lib/http";

// Who is signed in, and until when.
export async function GET(request: Request) {
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  return ok({ user: auth.user, authAt: auth.session.authAt, lastActiveAt: auth.session.lastActiveAt });
}

// Heartbeat: the browser reports officer input at most once a minute, which keeps the idle timer fresh.
// The absolute 9-hour limit is unchanged because authAt is carried over.
export async function POST(request: Request) {
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  const now = Date.now();
  await writeSession({ ...auth.session, lastActiveAt: now });
  await db.user.update({ where: { id: auth.user.id }, data: { lastActiveAt: new Date(now) } });
  return ok({ lastActiveAt: now, authAt: auth.session.authAt });
}

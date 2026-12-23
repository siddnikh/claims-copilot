import { NextResponse, type NextRequest } from "next/server";
import { readSessionToken, SESSION_COOKIE } from "@/lib/auth/session-token";

// Optimistic redirects only, from the cookie and without a database call. Every page, route handler and
// server action still checks the session and role itself through src/lib/auth/dal.ts.
const PROTECTED = ["/claims", "/metrics", "/audit", "/admin", "/account"];

const isProtected = (path: string) => PROTECTED.some((p) => path === p || path.startsWith(`${p}/`));

export default async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const opened = await readSessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  const active = opened?.state === "active";

  if (isProtected(path) && !active) {
    const url = new URL("/sign-in", request.nextUrl);
    url.searchParams.set("next", path + request.nextUrl.search);
    if (opened && opened.state !== "active") url.searchParams.set("reason", opened.state);
    return NextResponse.redirect(url);
  }
  if (path === "/" && active) return NextResponse.redirect(new URL("/claims", request.nextUrl));
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|webp|ico|txt)$).*)"],
};

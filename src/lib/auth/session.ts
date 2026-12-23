import "server-only";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { cookieMaxAgeSeconds, readSessionToken, SESSION_COOKIE, sealSession, type SessionPayload } from "@/lib/auth/session-token";

export async function readSession() {
  // The idle and 9-hour checks read the clock: tell Next this is request-time work, not prerenderable.
  await io();
  return readSessionToken((await cookies()).get(SESSION_COOKIE)?.value);
}

// Only callable from route handlers and server actions (cookies can't be set while rendering).
export async function writeSession(payload: SessionPayload) {
  const store = await cookies();
  store.set(SESSION_COOKIE, await sealSession(payload), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: cookieMaxAgeSeconds(payload),
  });
}

export async function startSession(user: { id: string; role: SessionPayload["role"]; sessionVersion: number }) {
  const now = Date.now();
  await writeSession({ userId: user.id, role: user.role, sessionVersion: user.sessionVersion, authAt: now, lastActiveAt: now });
}

export async function clearSession() {
  (await cookies()).delete(SESSION_COOKIE);
}

import { EncryptJWT, jwtDecrypt } from "jose";
import { ABSOLUTE_SESSION_MS, sessionState, type SessionState } from "@/lib/auth/idle";
import { isRole, type Role } from "@/lib/auth/roles";

// No next/headers here: proxy.ts and tests import this file too.

export const SESSION_COOKIE = process.env.NODE_ENV === "production" ? "__Host-cc_session" : "cc_session";

export type SessionPayload = {
  userId: string;
  role: Role;
  sessionVersion: number;
  // Milliseconds since epoch.
  authAt: number;
  lastActiveAt: number;
};

let keyPromise: Promise<Uint8Array> | null = null;

function key(): Promise<Uint8Array> {
  keyPromise ??= (async () => {
    const secret = process.env.SESSION_SECRET;
    if (!secret || secret.length < 32) {
      throw new Error("SESSION_SECRET must be set to at least 32 characters (generate one with: openssl rand -base64 32)");
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
    return new Uint8Array(digest);
  })();
  return keyPromise;
}

// Encrypted (A256GCM, direct key), not just signed: the role and user id are not readable from the cookie.
export async function sealSession(p: SessionPayload): Promise<string> {
  return new EncryptJWT({ role: p.role, sv: p.sessionVersion, at: p.authAt, lat: p.lastActiveAt })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setSubject(p.userId)
    .setIssuedAt(Math.floor(p.authAt / 1000))
    .setExpirationTime(Math.floor((p.authAt + ABSOLUTE_SESSION_MS) / 1000))
    .encrypt(await key());
}

export async function openSession(token: string | undefined | null): Promise<SessionPayload | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtDecrypt(token, await key(), { keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"] });
    const { sub, role, sv, at, lat } = payload as Record<string, unknown>;
    if (typeof sub !== "string" || !isRole(role) || typeof sv !== "number" || typeof at !== "number" || typeof lat !== "number") return null;
    return { userId: sub, role, sessionVersion: sv, authAt: at, lastActiveAt: lat };
  } catch {
    return null;
  }
}

export type OpenedSession = { payload: SessionPayload; state: SessionState } | null;

export async function readSessionToken(token: string | undefined | null, now = Date.now()): Promise<OpenedSession> {
  const payload = await openSession(token);
  if (!payload) return null;
  return { payload, state: sessionState(payload, now) };
}

export function cookieMaxAgeSeconds(p: SessionPayload, now = Date.now()) {
  return Math.max(0, Math.floor((p.authAt + ABSOLUTE_SESSION_MS - now) / 1000));
}

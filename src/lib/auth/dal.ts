import "server-only";
import { forbidden, redirect } from "next/navigation";
import { cache } from "react";
import { db } from "@/lib/db";
import { readSession } from "@/lib/auth/session";
import type { SessionPayload } from "@/lib/auth/session-token";
import { can, type Capability, type Role } from "@/lib/auth/roles";
import { readPreferences, type Preferences } from "@/lib/preferences";

// The only shape of the signed-in user that leaves the server.
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  employeeId: string | null;
  role: Role;
  approvalLimitPaise: number | null;
  preferences: Preferences;
  tourSeenAt: string | null;
  lastSignInAt: string | null;
};

export type AuthFailure = "none" | "idle" | "expired" | "revoked";

export type AuthResult = { ok: true; user: SessionUser; session: SessionPayload } | { ok: false; reason: AuthFailure };

// Cookie checks alone are not enough: the user must still exist, be active, and carry the current sessionVersion
// (bumped on deactivation, role change and password reset).
async function resolveAuth(): Promise<AuthResult> {
  const opened = await readSession();
  if (!opened) return { ok: false, reason: "none" };
  if (opened.state !== "active") return { ok: false, reason: opened.state };
  const u = await db.user.findUnique({ where: { id: opened.payload.userId } });
  if (!u || !u.active || !u.passwordHash || u.sessionVersion !== opened.payload.sessionVersion || u.role !== opened.payload.role) {
    return { ok: false, reason: "revoked" };
  }
  return {
    ok: true,
    session: opened.payload,
    user: {
      id: u.id,
      name: u.name,
      email: u.email,
      employeeId: u.employeeId,
      role: u.role,
      approvalLimitPaise: u.approvalLimitPaise,
      preferences: readPreferences(u.preferences),
      tourSeenAt: u.tourSeenAt?.toISOString() ?? null,
      lastSignInAt: u.lastSignInAt?.toISOString() ?? null,
    },
  };
}

// Deduplicated within one render pass; route handlers and server actions run it each call.
export const getAuth = cache(resolveAuth);

export async function getCurrentUser(): Promise<SessionUser | null> {
  const auth = await getAuth();
  return auth.ok ? auth.user : null;
}

const REASON_PARAM: Record<AuthFailure, string | null> = { none: null, idle: "idle", expired: "expired", revoked: "ended" };

export function signInPath(reason: AuthFailure, next?: string) {
  const params = new URLSearchParams();
  const r = REASON_PARAM[reason];
  if (r) params.set("reason", r);
  if (next && next.startsWith("/") && !next.startsWith("//")) params.set("next", next);
  const q = params.toString();
  return q ? `/sign-in?${q}` : "/sign-in";
}

// For pages and layouts: redirects to sign-in when there is no valid session.
export async function verifySession(next?: string): Promise<SessionUser> {
  const auth = await getAuth();
  if (!auth.ok) redirect(signInPath(auth.reason, next));
  return auth.user;
}

// For pages: renders the 403 page when the role is not allowed.
export async function requireRole(roles: readonly Role[], next?: string): Promise<SessionUser> {
  const user = await verifySession(next);
  if (!roles.includes(user.role)) forbidden();
  return user;
}

export async function requireCapability(capability: Capability, next?: string): Promise<SessionUser> {
  const user = await verifySession(next);
  if (!can(user.role, capability)) forbidden();
  return user;
}

// Browsers always send Origin on cross-site POST/PATCH/DELETE; reject any that isn't ours.
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  // With Referrer-Policy: no-referrer (next.config.ts), browsers send "Origin: null" even on same-origin POSTs.
  // Sandboxed frames send "null" too, so trust it only when the browser-set Sec-Fetch-Site says same-origin.
  if (origin === "null") return request.headers.get("sec-fetch-site") === "same-origin";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const json = (status: number, error: string) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

export type ApiAuth = { user: SessionUser; session: SessionPayload; response?: never } | { response: Response; user?: never; session?: never };

// For route handlers. Usage: const auth = await authorize(request, { capability: "users.manage" }); if (auth.response) return auth.response;
export async function authorize(request: Request, opts: { roles?: readonly Role[]; capability?: Capability } = {}): Promise<ApiAuth> {
  if (request.method !== "GET" && request.method !== "HEAD" && !sameOrigin(request)) {
    return { response: json(403, "Request came from another site.") };
  }
  const auth = await resolveAuth();
  if (!auth.ok) {
    const message = auth.reason === "idle" ? "Signed out after 30 minutes without activity." : auth.reason === "expired" ? "Your session ended after 9 hours. Sign in again." : "Sign in to continue.";
    return { response: json(401, message) };
  }
  if (opts.roles && !opts.roles.includes(auth.user.role)) return { response: json(403, "Your role does not allow this.") };
  if (opts.capability && !can(auth.user.role, opts.capability)) return { response: json(403, "Your role does not allow this.") };
  return { user: auth.user, session: auth.session };
}

export const actorFor = (user: { id: string }) => `officer:${user.id}` as const;

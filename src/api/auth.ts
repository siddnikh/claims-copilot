import { apiRequest } from "@/api/client";
import type { SessionUser } from "@/lib/auth/dal";

export function signIn(email: string, password: string) {
  return apiRequest<{ ok: true }>("/api/auth/sign-in", { body: { email, password } });
}

export function signOut(reason: "user" | "idle" = "user") {
  return apiRequest<{ ok: true }>(`/api/auth/sign-out${reason === "idle" ? "?reason=idle" : ""}`, { method: "POST" });
}

export function acceptInvite(token: string, password: string) {
  return apiRequest<{ ok: true }>("/api/auth/invite", { body: { token, password } });
}

export function heartbeat() {
  return apiRequest<{ lastActiveAt: number; authAt: number }>("/api/auth/session", { method: "POST" });
}

export function getSession() {
  return apiRequest<{ user: SessionUser; authAt: number; lastActiveAt: number }>("/api/auth/session");
}

export function changePassword(currentPassword: string, newPassword: string) {
  return apiRequest<{ ok: true }>("/api/auth/password", { body: { currentPassword, newPassword } });
}

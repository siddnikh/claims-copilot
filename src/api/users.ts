import { apiRequest } from "@/api/client";
import type { Role } from "@/lib/auth/roles";
import type { Preferences } from "@/lib/preferences";
import type { Invite, UserRow } from "@/lib/users";

export type NewUser = { name: string; email: string; employeeId?: string; role: Role; approvalLimitPaise?: number | null };

export type UserPatch = Partial<{ name: string; employeeId: string | null; role: Role; approvalLimitPaise: number | null; active: boolean }>;

export function listUsers() {
  return apiRequest<{ users: UserRow[] }>("/api/users");
}

export function addUsers(users: NewUser[]) {
  return apiRequest<{ invites: Invite[] }>("/api/users", { body: { users } });
}

export function updateUser(id: string, patch: UserPatch) {
  return apiRequest<{ user: UserRow }>(`/api/users/${encodeURIComponent(id)}`, { method: "PATCH", body: patch });
}

export function reissueInvite(id: string) {
  return apiRequest<{ invite: Invite }>(`/api/users/${encodeURIComponent(id)}/invite`, { method: "POST" });
}

export function updateMe(body: { preferences?: Partial<Preferences>; tourSeen?: boolean }) {
  return apiRequest<{ preferences: Preferences; tourSeenAt: string | null }>("/api/users/me", { method: "PATCH", body });
}

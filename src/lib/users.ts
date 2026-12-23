import { z } from "zod";
import { audit, type Actor } from "@/lib/audit";
import { db } from "@/lib/db";
import { hashInviteToken, hashPassword, newInviteToken, passwordProblem } from "@/lib/auth/password";
import { ROLES, type Role } from "@/lib/auth/roles";
import type { User } from "@/generated/prisma/client";

export type UserStatus = "invited" | "active" | "deactivated";

export type UserRow = {
  id: string;
  name: string;
  email: string;
  employeeId: string | null;
  role: Role;
  approvalLimitPaise: number | null;
  status: UserStatus;
  inviteExpiresAt: string | null;
  inviteExpired: boolean;
  lastActiveAt: string | null;
  lastSignInAt: string | null;
  createdAt: string;
};

export type Invite = { user: UserRow; inviteUrl: string; expiresAt: string };

export const NewUserSchema = z.object({
  name: z.string().trim().min(1, "Enter a name.").max(120),
  email: z.email("Enter a valid email.").trim().toLowerCase().max(200),
  employeeId: z.string().trim().max(40).nullish().transform((v) => v || null),
  role: z.enum(ROLES),
  approvalLimitPaise: z.number().int().nonnegative().nullable().optional(),
});

export const NewUsersSchema = z.object({ users: z.array(NewUserSchema).min(1).max(10) });

export const UserPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    employeeId: z.string().trim().max(40).nullable(),
    role: z.enum(ROLES),
    approvalLimitPaise: z.number().int().nonnegative().nullable(),
    active: z.boolean(),
  })
  .partial()
  .strict();

export function statusOf(u: Pick<User, "active" | "passwordHash">): UserStatus {
  if (!u.active) return "deactivated";
  return u.passwordHash ? "active" : "invited";
}

export function toUserRow(u: User): UserRow {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    employeeId: u.employeeId,
    role: u.role,
    approvalLimitPaise: u.approvalLimitPaise,
    status: statusOf(u),
    inviteExpiresAt: u.passwordHash ? null : (u.inviteExpiresAt?.toISOString() ?? null),
    inviteExpired: !u.passwordHash && u.active && (!u.inviteExpiresAt || u.inviteExpiresAt.getTime() < Date.now()),
    lastActiveAt: u.lastActiveAt?.toISOString() ?? null,
    lastSignInAt: u.lastSignInAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
  };
}

export async function listUsers(): Promise<UserRow[]> {
  const users = await db.user.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }] });
  return users.map(toUserRow);
}

const inviteUrl = (baseUrl: string, token: string) => `${baseUrl.replace(/\/$/, "")}/invite/${token}`;

export class UserError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export async function createUsers(raw: z.input<typeof NewUsersSchema>, actor: Actor, baseUrl: string): Promise<Invite[]> {
  const input = NewUsersSchema.parse(raw);
  const emails = input.users.map((u) => u.email);
  if (new Set(emails).size !== emails.length) throw new UserError("The same email appears twice.");
  const existing = await db.user.findMany({ where: { email: { in: emails } }, select: { email: true } });
  if (existing.length) throw new UserError(`Already added: ${existing.map((e) => e.email).join(", ")}.`, 409);

  const invites: Invite[] = [];
  await db.$transaction(async (tx) => {
    for (const u of input.users) {
      const { token, tokenHash, expiresAt } = newInviteToken();
      const user = await tx.user.create({
        data: { ...u, approvalLimitPaise: u.approvalLimitPaise ?? null, inviteTokenHash: tokenHash, inviteExpiresAt: expiresAt },
      });
      invites.push({ user: toUserRow(user), inviteUrl: inviteUrl(baseUrl, token), expiresAt: expiresAt.toISOString() });
    }
  });
  for (const i of invites) await audit(null, actor, "user.invited", { userId: i.user.id, email: i.user.email, role: i.user.role });
  return invites;
}

// Also the password reset: the old password and every open session stop working immediately.
export async function reissueInvite(userId: string, actor: Actor, baseUrl: string): Promise<Invite> {
  const current = await db.user.findUnique({ where: { id: userId } });
  if (!current) throw new UserError("User not found.", 404);
  if (!current.active) throw new UserError("Reactivate this person before sending a new link.");
  const { token, tokenHash, expiresAt } = newInviteToken();
  const user = await db.user.update({
    where: { id: userId },
    data: { inviteTokenHash: tokenHash, inviteExpiresAt: expiresAt, passwordHash: null, sessionVersion: { increment: 1 } },
  });
  await audit(null, actor, "user.invite_reissued", { userId, email: user.email });
  return { user: toUserRow(user), inviteUrl: inviteUrl(baseUrl, token), expiresAt: expiresAt.toISOString() };
}

export async function updateUser(userId: string, patch: z.infer<typeof UserPatchSchema>, actor: Actor, actingUserId: string): Promise<UserRow> {
  const current = await db.user.findUnique({ where: { id: userId } });
  if (!current) throw new UserError("User not found.", 404);
  if (userId === actingUserId && (patch.role !== undefined || patch.active === false)) {
    throw new UserError("You can't change your own role or deactivate yourself. Ask another admin.");
  }
  const endsSessions = (patch.role !== undefined && patch.role !== current.role) || (patch.active !== undefined && patch.active !== current.active);
  const user = await db.user.update({
    where: { id: userId },
    data: { ...patch, ...(endsSessions ? { sessionVersion: { increment: 1 } } : {}) },
  });
  const changes = Object.fromEntries(
    Object.entries(patch).map(([k, v]) => [k, { from: (current as Record<string, unknown>)[k] ?? null, to: v ?? null }]),
  );
  await audit(null, actor, patch.active === false ? "user.deactivated" : patch.active === true ? "user.reactivated" : "user.updated", {
    userId,
    changes,
  } as never);
  return toUserRow(user);
}

export async function findInvite(token: string) {
  const user = await db.user.findUnique({ where: { inviteTokenHash: hashInviteToken(token) } });
  if (!user || !user.active || !user.inviteExpiresAt || user.inviteExpiresAt.getTime() < Date.now()) return null;
  return user;
}

// Single use: the conditional update only succeeds for the request that still sees this token.
export async function acceptInvite(token: string, password: string): Promise<User> {
  const problem = passwordProblem(password);
  if (problem) throw new UserError(problem);
  const user = await findInvite(token);
  if (!user) throw new UserError("This invite link has expired or was already used. Ask your admin for a new one.", 410);
  const passwordHash = await hashPassword(password);
  const tokenHash = hashInviteToken(token);
  const res = await db.user.updateMany({
    where: { id: user.id, inviteTokenHash: tokenHash },
    data: { passwordHash, inviteTokenHash: null, inviteExpiresAt: null, sessionVersion: { increment: 1 }, lastSignInAt: new Date(), lastActiveAt: new Date() },
  });
  if (res.count !== 1) throw new UserError("This invite link was already used.", 410);
  await audit(null, `officer:${user.id}`, "auth.invite_accepted", { userId: user.id });
  return db.user.findUniqueOrThrow({ where: { id: user.id } });
}

import { afterAll, describe, expect, test } from "bun:test";
import { db } from "@/lib/db";
import { verifyPassword } from "@/lib/auth/password";
import { acceptInvite, createUsers, findInvite, reissueInvite, updateUser, UserError } from "@/lib/users";

// Uses the local Postgres from .env; every user created here has an @users-test.invalid email and is removed afterwards.
const DOMAIN = "users-test.invalid";
const email = (name: string) => `${name}-${Date.now()}@${DOMAIN}`;
const tokenOf = (url: string) => url.split("/invite/")[1];

afterAll(async () => {
  await db.user.deleteMany({ where: { email: { endsWith: `@${DOMAIN}` } } });
});

describe("invites", () => {
  test("an officer is invited, sets a password once, and the link then stops working", async () => {
    const [invite] = await createUsers({ users: [{ name: "Asha Rao", email: email("asha"), employeeId: "E101", role: "officer" }] }, "system", "http://localhost:3000");
    expect(invite.user.status).toBe("invited");
    expect(invite.inviteUrl).toStartWith("http://localhost:3000/invite/");

    const token = tokenOf(invite.inviteUrl);
    const stored = await db.user.findUniqueOrThrow({ where: { id: invite.user.id } });
    expect(stored.inviteTokenHash).not.toBe(token);

    await expect(acceptInvite(token, "short")).rejects.toThrow("at least 12");
    const user = await acceptInvite(token, "a long enough passphrase");
    expect(user.passwordHash).not.toBeNull();
    expect(await verifyPassword(user.passwordHash, "a long enough passphrase")).toBe(true);
    expect(user.inviteTokenHash).toBeNull();

    await expect(acceptInvite(token, "another long passphrase")).rejects.toBeInstanceOf(UserError);
    expect(await findInvite(token)).toBeNull();
  });

  test("a new link voids the old link, the password and open sessions", async () => {
    const [invite] = await createUsers({ users: [{ name: "Ravi K", email: email("ravi"), role: "officer" }] }, "system", "http://x");
    const user = await acceptInvite(tokenOf(invite.inviteUrl), "first password here");
    const reset = await reissueInvite(user.id, "system", "http://x");
    const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.passwordHash).toBeNull();
    expect(after.sessionVersion).toBeGreaterThan(user.sessionVersion);
    expect(reset.user.status).toBe("invited");
    expect(await findInvite(tokenOf(invite.inviteUrl))).toBeNull();
    expect(await findInvite(tokenOf(reset.inviteUrl))).not.toBeNull();
  });

  test("expired links don't work", async () => {
    const [invite] = await createUsers({ users: [{ name: "Old Link", email: email("old"), role: "officer" }] }, "system", "http://x");
    await db.user.update({ where: { id: invite.user.id }, data: { inviteExpiresAt: new Date(Date.now() - 1000) } });
    expect(await findInvite(tokenOf(invite.inviteUrl))).toBeNull();
  });

  test("duplicate emails are refused", async () => {
    const e = email("dup");
    await createUsers({ users: [{ name: "One", email: e, role: "officer" }] }, "system", "http://x");
    await expect(createUsers({ users: [{ name: "Two", email: e, role: "officer" }] }, "system", "http://x")).rejects.toThrow("Already added");
  });
});

describe("updateUser", () => {
  test("role change and deactivation end sessions; admins can't demote or deactivate themselves", async () => {
    const [a, o] = await createUsers(
      { users: [{ name: "Admin", email: email("adm"), role: "admin" }, { name: "Officer", email: email("off"), role: "officer" }] },
      "system",
      "http://x",
    );
    const before = await db.user.findUniqueOrThrow({ where: { id: o.user.id } });
    await updateUser(o.user.id, { role: "team_lead" }, "system", a.user.id);
    const promoted = await db.user.findUniqueOrThrow({ where: { id: o.user.id } });
    expect(promoted.role).toBe("team_lead");
    expect(promoted.sessionVersion).toBe(before.sessionVersion + 1);

    await updateUser(o.user.id, { approvalLimitPaise: 10_000_000 }, "system", a.user.id);
    expect((await db.user.findUniqueOrThrow({ where: { id: o.user.id } })).sessionVersion).toBe(promoted.sessionVersion);

    const off = await updateUser(o.user.id, { active: false }, "system", a.user.id);
    expect(off.status).toBe("deactivated");

    await expect(updateUser(a.user.id, { role: "officer" }, "system", a.user.id)).rejects.toThrow("own role");
    await expect(updateUser(a.user.id, { active: false }, "system", a.user.id)).rejects.toThrow("own role");
  });
});

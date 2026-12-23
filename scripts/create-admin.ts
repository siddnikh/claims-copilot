// Creates the first admin (or any admin) and prints a one-time invite link. Writes to the database in DATABASE_URL.
//
//   bun scripts/create-admin.ts --email admin@starrhealth.in --name "Priya Iyer"
//   options: --employee-id <id>, --base-url <url> (default APP_BASE_URL, else http://localhost:3000),
//            --reset (existing admin: void their password and sessions, print a new link), --yes (skip the confirmation)
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { db } from "@/lib/db";
import { createUsers, NewUserSchema, reissueInvite } from "@/lib/users";

const { values } = parseArgs({
  options: {
    email: { type: "string" },
    name: { type: "string" },
    "employee-id": { type: "string" },
    "base-url": { type: "string" },
    reset: { type: "boolean", default: false },
    yes: { type: "boolean", default: false },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function describeDatabase(url: string | undefined) {
  if (!url) fail("DATABASE_URL is not set. Put it in .env or the environment.");
  const u = new URL(url);
  return { label: `${u.hostname}:${u.port || "5432"}/${u.pathname.replace(/^\//, "")}`, name: u.pathname.replace(/^\//, "") };
}

async function confirm(dbName: string) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Type the database name (${dbName}) to continue: `);
  rl.close();
  if (answer.trim() !== dbName) fail("Database name didn't match. Nothing was written.");
}

async function main() {
  if (!values.email || (!values.name && !values.reset)) {
    fail('Usage: bun scripts/create-admin.ts --email <email> --name "<full name>" [--employee-id <id>] [--base-url <url>] [--reset] [--yes]');
  }
  const target = describeDatabase(process.env.DATABASE_URL);
  const baseUrl = values["base-url"] ?? process.env.APP_BASE_URL ?? "http://localhost:3000";
  console.log(`Database: ${target.label}`);
  console.log(`Invite links will start with: ${baseUrl}/invite/`);
  if (!values.yes) await confirm(target.name);

  const email = values.email.trim().toLowerCase();
  const existing = await db.user.findUnique({ where: { email } });

  if (existing) {
    if (!values.reset) fail(`${email} already exists (${existing.role}). Pass --reset to issue them a new link.`);
    if (existing.role !== "admin") fail(`${email} is a ${existing.role}, not an admin. Change roles from /admin/users.`);
    const invite = await reissueInvite(existing.id, "system", baseUrl);
    console.log(`\nNew link for ${invite.user.name} (valid until ${invite.expiresAt}). Their old password no longer works:\n\n  ${invite.inviteUrl}\n`);
    return;
  }

  const parsed = NewUserSchema.safeParse({ name: values.name, email, employeeId: values["employee-id"], role: "admin" });
  if (!parsed.success) fail(parsed.error.issues.map((i) => i.message).join(" "));
  const [invite] = await createUsers({ users: [parsed.data] }, "system", baseUrl);
  console.log(`\nAdmin ${invite.user.name} <${invite.user.email}> created. Open this link once to set a password (valid 72 hours):\n\n  ${invite.inviteUrl}\n`);
}

main()
  .catch((e) => fail(e instanceof Error ? e.message : String(e)))
  .finally(() => db.$disconnect());

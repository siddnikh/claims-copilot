// Dev only. Prepares a local database for working on the claim view: creates one officer and two team leads
// with a known password, and turns claims ingested through the eval hook (source "eval") into officer-intake
// claims (source "upload") so they behave like real work in the workbench.
//
//   bun scripts/dev-claim-view-seed.ts [--password <12+ chars>] [--claims CLM008,CLM013,CLM016]
//
// Refuses to run against anything but a database on localhost, and in production.
import { parseArgs } from "node:util";
import { db } from "@/lib/db";
import { hashPassword, passwordProblem } from "@/lib/auth/password";

const { values } = parseArgs({ options: { password: { type: "string", default: "pilot-password-1" }, claims: { type: "string" } } });

const USERS = [
  { email: "asha.rao@starr.example", name: "Asha Rao", role: "officer" as const, approvalLimitPaise: 50_000_000 },
  { email: "ravi.menon@starr.example", name: "Ravi Menon", role: "team_lead" as const, approvalLimitPaise: null },
  { email: "kavya.iyer@starr.example", name: "Kavya Iyer", role: "team_lead" as const, approvalLimitPaise: null },
];

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("dev-claim-view-seed is for local development only");
  const host = new URL(process.env.DATABASE_URL ?? "postgres://invalid").hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`Refusing to write to ${host}: only a local database is allowed`);
  const problem = passwordProblem(values.password!);
  if (problem) throw new Error(problem);

  const passwordHash = await hashPassword(values.password!);
  for (const u of USERS) {
    await db.user.upsert({ where: { email: u.email }, create: { ...u, passwordHash }, update: { name: u.name, role: u.role, approvalLimitPaise: u.approvalLimitPaise, passwordHash, active: true } });
    console.log(`${u.role.padEnd(9)} ${u.email}`);
  }
  const ids = values.claims?.split(",").map((s) => s.trim()).filter(Boolean);
  const res = await db.claim.updateMany({ where: { source: "eval", ...(ids ? { externalId: { in: ids } } : {}) }, data: { source: "upload" } });
  console.log(`Password for all three: the --password value. Adopted ${res.count} eval claims as officer intake.`);
}

main()
  .catch((e) => {
    console.error((e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());

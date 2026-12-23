// Seeds a LOCAL database with synthetic workbench activity for the metrics, audit and chat screens:
// three users, one fully read gold claim (CLM013) to chat with, ~30 decided claims over the last 30 days
// (overrides with reasons, planted test claims, core confirmations, model calls) and open claims at every
// age. Refuses any DATABASE_URL that is not on localhost. Run once per database; it stops if already seeded.
//
//   bun scripts/seed-workbench.ts --password "<12+ characters>"
//   options: --gold CLM013 (the claim to read in for chat), --yes (skip the confirmation)
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { db } from "@/lib/db";
import { hashPassword, passwordProblem } from "@/lib/auth/password";
import { costUsd } from "@/lib/llm";
import { insertGoldClaim } from "@/lib/testing/gold-claim";
import type { Decision, Prisma } from "@/generated/prisma/client";

const { values } = parseArgs({
  options: { password: { type: "string" }, gold: { type: "string", default: "CLM013" }, yes: { type: "boolean", default: false } },
});

const PREFIX = "SEED-";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// Deterministic, so two runs on fresh databases give the same numbers.
let state = 20261223;
const rand = () => ((state = (state * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31);
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const between = (a: number, b: number) => a + rand() * (b - a);

const PLANS = [
  { plan: "SENIOR", policy: "STH2401702" },
  { plan: "FAMILY", policy: "STH2400074" },
  { plan: "SMART", policy: "STH2400011" },
];
const REASONS = ["extraction_wrong", "rule_wrong", "rule_missing", "policy_interpretation_wrong", "fraud_signal_wrong", "other"];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) fail("DATABASE_URL is not set.");
  const u = new URL(url);
  if (!["localhost", "127.0.0.1", "::1"].includes(u.hostname)) fail(`Refusing to seed ${u.hostname}: this script only writes to a local database.`);
  const password = values.password ?? fail('Usage: bun scripts/seed-workbench.ts --password "<12+ characters>"');
  const problem = passwordProblem(password);
  if (problem) fail(problem);
  const dbName = u.pathname.replace(/^\//, "");
  console.log(`Database: ${u.hostname}:${u.port || "5432"}/${dbName}`);
  if (!values.yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`Type the database name (${dbName}) to continue: `);
    rl.close();
    if (answer.trim() !== dbName) fail("Database name didn't match. Nothing was written.");
  }
  if (await db.claim.findFirst({ where: { externalId: { startsWith: PREFIX } } })) fail("Already seeded (claims starting with SEED- exist). Use a fresh database to reseed.");

  const passwordHash = await hashPassword(password);
  const mkUser = (email: string, name: string, role: "officer" | "team_lead") =>
    db.user.upsert({ where: { email }, update: {}, create: { email, name, role, passwordHash, employeeId: email.split("@")[0] } });
  const lead = await mkUser("seed-lead@example.test", "Meera Lead", "team_lead");
  const officers = [await mkUser("seed-officer1@example.test", "Arjun Rao", "officer"), await mkUser("seed-officer2@example.test", "Kavya Nair", "officer")];
  const now = Date.now();

  // 1. A real claim to chat with, ready for review.
  const goldId = await insertGoldClaim(values.gold, { externalId: `${PREFIX}${values.gold}`, data: { assignedToId: officers[0].id, assignedAt: new Date(now - 2 * HOUR), receivedAt: new Date(now - 3 * DAY) } });
  for (const step of ["page.extract", "page.extract", "page.extract", "page.extract", "page.extract", "page.extract.escalate"]) {
    const usage = { inputTokens: Math.round(between(2500, 4000)), outputTokens: Math.round(between(500, 1200)), cacheReadTokens: 1800, cacheWriteTokens: 0 };
    await db.llmCall.create({ data: { claimId: goldId, step, model: "claude-opus-5-5", ...usage, costUsd: costUsd("claude-opus-5-5", usage), latencyMs: Math.round(between(6_000, 22_000)), createdAt: new Date(now - 3 * DAY + HOUR) } });
  }

  // 2. Decided claims spread over the last 30 days.
  let decidedCount = 0;
  for (let i = 0; i < 30; i++) {
    const p = pick(PLANS);
    const officer = pick(officers);
    const planted = i % 10 === 3;
    const decidedAt = new Date(now - between(0.2, 29.5) * DAY);
    const late = i % 9 === 0;
    const receivedAt = new Date(decidedAt.getTime() - (late ? between(15.2, 18) : between(0.3, 6)) * DAY);
    const readyAt = new Date(receivedAt.getTime() + between(0.05, 0.4) * HOUR);
    const openedAt = new Date(decidedAt.getTime() - between(0.2, 3) * HOUR);
    const billed = Math.round(between(20_000, 180_000)) * 100;
    const copilotDecision: Decision = pick(["approve", "approve", "partial", "partial", "query"] as const);
    const copilotPayable = copilotDecision === "approve" ? billed : Math.round(billed * between(0.5, 0.9));
    const overridden = planted ? i !== 23 : rand() < 0.25;
    const officerDecision: Decision = overridden ? (copilotDecision === "approve" ? "partial" : copilotDecision === "query" ? "approve" : "partial") : copilotDecision === "query" ? "approve" : copilotDecision;
    const officerPayable = overridden ? Math.round(copilotPayable * between(0.6, 0.95)) : copilotDecision === "query" ? copilotPayable : copilotPayable;
    const realOverride = officerDecision !== copilotDecision || officerPayable !== copilotPayable;

    const claim = await db.claim.create({
      data: {
        externalId: `${PREFIX}D${String(i + 1).padStart(3, "0")}`,
        policyNumber: p.policy,
        source: planted ? "planted" : "upload",
        status: "ready",
        stage: "ready",
        progress: 100,
        member: { policyNumber: p.policy, plan: p.plan } as Prisma.InputJsonValue,
        totalBilledPaise: billed,
        decision: copilotDecision,
        payablePaise: copilotPayable,
        officerDecision,
        officerPayablePaise: officerPayable,
        officerId: officer.id,
        assignedToId: officer.id,
        assignedAt: readyAt,
        intimatedAt: new Date(receivedAt.getTime() - between(0, 2) * DAY),
        receivedAt,
        readyAt,
        decidedAt,
      },
    });
    await db.auditEvent.create({ data: { claimId: claim.id, actor: `officer:${officer.id}`, type: "claim.opened", payload: {}, createdAt: openedAt } });
    await db.officerAction.create({
      data: {
        claimId: claim.id,
        officerId: officer.id,
        action: realOverride ? "override" : "approve",
        fromDecision: copilotDecision,
        toDecision: officerDecision,
        fromPaise: copilotPayable,
        toPaise: officerPayable,
        reason: realOverride ? "Seeded override" : null,
        reasonCategory: realOverride ? (i % 7 === 5 ? null : pick(REASONS)) : null,
        createdAt: decidedAt,
      },
    });
    await db.auditEvent.create({
      data: { claimId: claim.id, actor: `officer:${officer.id}`, type: realOverride ? "officer.override" : "officer.approve", payload: { decision: officerDecision, payablePaise: officerPayable }, createdAt: decidedAt },
    });
    if (rand() < 0.8) {
      const reconciledAt = new Date(decidedAt.getTime() + between(0.05, 2) * HOUR);
      await db.coreSubmission.create({
        data: { claimId: claim.id, requestId: `seed-${claim.id}`, decision: officerDecision, payablePaise: officerPayable, remarks: "seed", status: "submitted", attempts: 1, referenceNumber: String(400000 + i), submittedAt: decidedAt, reconciledAt },
      });
    }
    const pages = Math.ceil(between(3, 8));
    for (let k = 0; k < pages; k++) {
      const usage = { inputTokens: Math.round(between(2500, 4000)), outputTokens: Math.round(between(400, 1200)), cacheReadTokens: 1800, cacheWriteTokens: k === 0 ? 1800 : 0 };
      const step = k === pages - 1 && rand() < 0.3 ? "page.extract.escalate" : "page.extract";
      await db.llmCall.create({
        data: { claimId: claim.id, step, model: "claude-opus-5-5", ...usage, costUsd: costUsd("claude-opus-5-5", usage), latencyMs: Math.round(between(5_000, step === "page.extract" ? 18_000 : 30_000)), ok: rand() > 0.04, createdAt: new Date(receivedAt.getTime() + 60_000 * (k + 1)) },
      });
    }
    decidedCount++;
  }

  // 3. Open claims at every age of the 15-day clock, two of them over it.
  const ages = [0.5, 2, 5, 6.5, 9, 10.5, 13, 14.2, 16.5, 19];
  for (const [i, age] of ages.entries()) {
    const p = pick(PLANS);
    const receivedAt = new Date(now - age * DAY);
    const billed = Math.round(between(20_000, 150_000)) * 100;
    await db.claim.create({
      data: {
        externalId: `${PREFIX}O${String(i + 1).padStart(3, "0")}`,
        policyNumber: p.policy,
        status: "ready",
        stage: "ready",
        progress: 100,
        member: { policyNumber: p.policy, plan: p.plan } as Prisma.InputJsonValue,
        totalBilledPaise: billed,
        decision: "partial",
        payablePaise: Math.round(billed * 0.8),
        assignedToId: i % 3 === 2 ? null : officers[i % 2].id,
        intimatedAt: new Date(receivedAt.getTime() - DAY),
        receivedAt,
        readyAt: new Date(receivedAt.getTime() + 0.2 * HOUR),
      },
    });
  }

  console.log(`Seeded ${decidedCount} decided and ${ages.length} open claims, plus ${values.gold} as ${PREFIX}${values.gold} (id ${goldId}).`);
  console.log(`Sign in as ${lead.email} (team lead) or ${officers.map((o) => o.email).join(", ")} with the password you passed.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());

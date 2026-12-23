// Seeds demo claims in every queue state (UX spec 3.1) plus three demo users, for trying the workbench locally.
// Idempotent: claims and users that already exist are left exactly as they are. Refuses any non-local database.
//
//   bun scripts/seed-demo.ts            (prints invite links for demo users it creates)
//   options: --base-url <url> (default APP_BASE_URL, else http://localhost:3000)
import { parseArgs } from "node:util";
import { db } from "@/lib/db";
import { createUsers } from "@/lib/users";
import type { Prisma } from "@/generated/prisma/client";

const { values } = parseArgs({ options: { "base-url": { type: "string" } } });

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function localDatabase(url: string | undefined) {
  if (!url) throw new Error("DATABASE_URL is not set.");
  const u = new URL(url);
  if (!LOCAL_HOSTS.has(u.hostname)) throw new Error(`Refusing to seed ${u.hostname}: demo data only goes into a database on localhost.`);
  return `${u.hostname}:${u.port || "5432"}${u.pathname}`;
}

const DAY = 86_400_000;
const daysAgo = (d: number, hours = 0) => new Date(Date.now() - d * DAY - hours * 3_600_000);
const rupees = (r: number) => r * 100;

// A 1x1 PNG: stands in for scanned pages so documents and pages have real bytes.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

type Plan = "SMART" | "FAMILY" | "SENIOR";
const member = (policyNumber: string, memberName: string, age: number, gender: string, plan: Plan, sumInsured: number) => ({
  policyNumber,
  plan,
  memberName,
  age,
  gender,
  dateOfBirth: `${2026 - age}-04-12`,
  sumInsuredPaise: rupees(sumInsured),
  firstPolicyStartDate: "2022-04-01",
});

type PageSpec = { status?: "pending" | "done" | "failed"; confidence?: number; handwritten?: boolean; language?: string; docType?: string; error?: string };

type Spec = {
  externalId: string;
  receivedDaysAgo: number;
  source?: string;
  network?: boolean;
  status: "queued" | "processing" | "ready" | "failed";
  stage?: string;
  progress?: number;
  error?: string;
  member?: ReturnType<typeof member>;
  hospital?: string;
  billed?: number;
  decision?: "approve" | "partial" | "reject" | "query";
  payable?: number;
  fraud?: { type: string; severity: "high" | "medium" | "low"; message: string }[];
  pages?: PageSpec[];
  assignee?: "asha" | "vikram" | "meera";
  workflowState?: "none" | "awaiting_documents" | "pending_signoff";
  officerDecision?: "approve" | "partial" | "reject";
  decidedHoursAgo?: number;
  core?: { status: string; attempts: number; referenceNumber?: string; reconciled?: boolean; corePayable?: number };
  letterDaysAgo?: number;
  deadJob?: string;
};

const done = (n: number, extra: PageSpec = {}): PageSpec[] => Array.from({ length: n }, () => ({ status: "done", confidence: 0.95, ...extra }));

const SPECS: Spec[] = [
  { externalId: "DEMO-001", receivedDaysAgo: 1, status: "ready", member: member("STH2400074", "Ramesh Kumar", 46, "Male", "SMART", 500_000), hospital: "Sunrise Multispeciality Hospital, Pune", billed: 41_500, decision: "approve", payable: 41_500, pages: done(6) },
  { externalId: "DEMO-002", receivedDaysAgo: 10, status: "ready", member: member("STH2400112", "Lakshmi Iyer", 67, "Female", "SENIOR", 300_000), hospital: "Apollo Hospitals, Chennai", billed: 88_200, decision: "partial", payable: 52_400, pages: done(9) },
  {
    externalId: "DEMO-003",
    receivedDaysAgo: 13,
    status: "ready",
    member: member("STH2400131", "Arjun Mehta", 34, "Male", "FAMILY", 1_000_000),
    hospital: "City Care Hospital, Nagpur",
    billed: 97_250,
    decision: "query",
    payable: 43_743,
    fraud: [{ type: "total_mismatch", severity: "high", message: "The bill total (₹97,250) does not match its lines (₹57,250)." }],
    pages: done(7),
  },
  { externalId: "DEMO-004", receivedDaysAgo: 4, status: "ready", member: member("STH2400145", "Fatima Shaikh", 29, "Female", "FAMILY", 500_000), hospital: "Lilavati Hospital, Mumbai", billed: 64_000, decision: "reject", payable: 0, pages: done(5), assignee: "asha" },
  {
    externalId: "DEMO-005",
    receivedDaysAgo: 6,
    network: false,
    status: "ready",
    member: member("STH2400160", "Suresh Yadav", 58, "Male", "SMART", 1_500_000),
    hospital: "Shri Ram Nursing Home, Lucknow",
    billed: 1_42_000,
    decision: "partial",
    payable: 1_18_500,
    pages: [...done(8), { status: "done", confidence: 0.62, handwritten: true, language: "hi", docType: "prescription" }, { status: "failed", error: "page could not be read after 4 attempts" }],
  },
  { externalId: "DEMO-006", receivedDaysAgo: 0, status: "processing", stage: "reading_pages", progress: 42, pages: [...done(4), ...Array.from({ length: 5 }, () => ({ status: "pending" as const }))] },
  { externalId: "DEMO-007", receivedDaysAgo: 0, status: "queued", stage: "queued", progress: 0 },
  {
    externalId: "DEMO-008",
    receivedDaysAgo: 2,
    status: "failed",
    stage: "adjudicating",
    progress: 80,
    error: "claim.adjudicate: core system busy (SYSTEM_BUSY) after 4 attempts",
    pages: done(4),
    deadJob: "claim.adjudicate",
  },
  { externalId: "DEMO-009", receivedDaysAgo: 9, status: "ready", member: member("STH2400188", "Priya Nair", 41, "Female", "FAMILY", 500_000), hospital: "Manipal Hospital, Bengaluru", billed: 36_800, decision: "query", payable: 0, pages: done(3), assignee: "vikram", workflowState: "awaiting_documents", letterDaysAgo: 8 },
  { externalId: "DEMO-010", receivedDaysAgo: 7, status: "ready", member: member("STH2400190", "Mohan Das", 72, "Male", "SENIOR", 300_000), hospital: "AIIMS, New Delhi", billed: 54_000, decision: "reject", payable: 0, pages: done(6), assignee: "asha", workflowState: "pending_signoff", officerDecision: "reject" },
  { externalId: "DEMO-011", receivedDaysAgo: 3, status: "ready", member: member("STH2400201", "Kavita Joshi", 38, "Female", "SMART", 500_000), hospital: "Ruby Hall Clinic, Pune", billed: 28_400, decision: "approve", payable: 28_400, pages: done(4), assignee: "vikram", officerDecision: "approve", decidedHoursAgo: 0.2, core: { status: "pending", attempts: 1 } },
  { externalId: "DEMO-012", receivedDaysAgo: 5, status: "ready", member: member("STH2400214", "Imran Khan", 51, "Male", "FAMILY", 1_000_000), hospital: "Fortis Hospital, Mohali", billed: 72_300, decision: "partial", payable: 61_000, pages: done(8), assignee: "asha", officerDecision: "partial", decidedHoursAgo: 1, core: { status: "pending", attempts: 2 } },
  { externalId: "DEMO-013", receivedDaysAgo: 4, status: "ready", member: member("STH2400220", "Neha Gupta", 27, "Female", "SMART", 300_000), hospital: "Max Super Speciality, Saket", billed: 19_900, decision: "approve", payable: 19_900, pages: done(3), assignee: "vikram", officerDecision: "approve", decidedHoursAgo: 2, core: { status: "submitted", attempts: 1, referenceNumber: "CORE-482913", reconciled: true, corePayable: 19_900 } },
  { externalId: "DEMO-014", receivedDaysAgo: 6, status: "ready", member: member("STH2400233", "Rahul Verma", 63, "Male", "SENIOR", 500_000), hospital: "Kokilaben Hospital, Mumbai", billed: 1_05_000, decision: "partial", payable: 70_000, pages: done(10), assignee: "asha", officerDecision: "partial", decidedHoursAgo: 3, core: { status: "submitted", attempts: 1, referenceNumber: "CORE-482977", reconciled: true, corePayable: 84_000 } },
  {
    externalId: "DEMO-015",
    receivedDaysAgo: 16,
    status: "ready",
    member: member("STH2400247", "Anita Desai", 44, "Female", "FAMILY", 500_000),
    hospital: "Sahyadri Hospital, Pune",
    billed: 45_600,
    decision: "approve",
    payable: 45_600,
    fraud: [{ type: "duplicate_bill", severity: "high", message: "Bill SH/2026/1182 was already claimed under DEMO-002." }],
    pages: done(5),
  },
  // Sent through the grader's test hook: must never appear in an officer queue.
  { externalId: "EVAL-DEMO-001", source: "eval", receivedDaysAgo: 0, status: "ready", member: member("STH2400074", "Hidden Eval", 40, "Male", "SMART", 500_000), hospital: "Hidden", billed: 10_000, decision: "approve", payable: 10_000, pages: done(1) },
];

const DEMO_USERS = [
  { key: "asha", name: "Asha Rao", email: "asha.rao@demo.starrhealth.in", role: "officer" as const },
  { key: "vikram", name: "Vikram Shah", email: "vikram.shah@demo.starrhealth.in", role: "officer" as const },
  { key: "meera", name: "Meera Nair", email: "meera.nair@demo.starrhealth.in", role: "team_lead" as const },
];

async function seedUsers(baseUrl: string) {
  const ids: Record<string, string> = {};
  for (const u of DEMO_USERS) {
    const existing = await db.user.findUnique({ where: { email: u.email }, select: { id: true } });
    if (existing) {
      ids[u.key] = existing.id;
      continue;
    }
    const [invite] = await createUsers({ users: [{ name: u.name, email: u.email, role: u.role }] }, "system", baseUrl);
    ids[u.key] = invite.user.id;
    console.log(`  ${u.name} (${u.role}): ${invite.inviteUrl}`);
  }
  return ids;
}

async function seedClaim(s: Spec, users: Record<string, string>) {
  if (await db.claim.findUnique({ where: { externalId: s.externalId }, select: { id: true } })) return false;
  const receivedAt = daysAgo(s.receivedDaysAgo, 2);
  const decidedAt = s.decidedHoursAgo != null ? new Date(Date.now() - s.decidedHoursAgo * 3_600_000) : null;
  const assigneeId = s.assignee ? users[s.assignee] : null;
  const ready = s.status === "ready";

  const claim = await db.claim.create({
    data: {
      externalId: s.externalId,
      policyNumber: s.member?.policyNumber ?? "STH2400074",
      source: s.source ?? "upload",
      network: s.network ?? true,
      status: s.status,
      stage: s.stage ?? (ready ? "ready" : s.status),
      progress: s.progress ?? (ready ? 100 : 0),
      error: s.error,
      member: s.member as Prisma.InputJsonValue | undefined,
      fields: s.member
        ? { patient_name: s.member.memberName, admission_date: "2026-12-08", discharge_date: "2026-12-12", diagnosis: "Acute appendicitis", total_billed: s.billed ?? null }
        : undefined,
      totalBilledPaise: s.billed != null ? rupees(s.billed) : null,
      decision: s.decision,
      payablePaise: s.payable != null ? rupees(s.payable) : null,
      fraudFlags: (s.fraud ?? []).filter((f) => f.severity !== "low").map((f) => f.type),
      officerDecision: s.officerDecision,
      officerPayablePaise: s.officerDecision ? rupees(s.payable ?? 0) : null,
      officerId: s.officerDecision && assigneeId ? assigneeId : null,
      assignedToId: assigneeId,
      assignedAt: assigneeId ? daysAgo(Math.max(0, s.receivedDaysAgo - 1)) : null,
      workflowState: s.workflowState ?? "none",
      receivedAt,
      readyAt: ready ? new Date(receivedAt.getTime() + 600_000) : null,
      decidedAt,
    },
  });

  const pages = s.pages ?? [];
  if (pages.length) {
    await db.document.create({
      data: {
        claimId: claim.id,
        filename: `${s.externalId.toLowerCase()}-scan.png`,
        mimeType: "image/png",
        sha256: `demo-${s.externalId}`,
        sizeBytes: PNG.byteLength,
        bytes: PNG,
        pageCount: pages.length,
        pages: {
          create: pages.map((p, pageIndex) => ({
            claimId: claim.id,
            pageIndex,
            status: p.status ?? "done",
            confidence: p.status === "done" || !p.status ? (p.confidence ?? 0.95) : null,
            handwritten: p.handwritten ?? false,
            language: p.language ?? "en",
            docType: p.docType ?? (pageIndex === 0 ? "bill" : "other"),
            error: p.error,
          })),
        },
      },
    });
  }
  if (s.hospital) await db.extractedField.create({ data: { claimId: claim.id, name: "hospital", value: s.hospital } });
  for (const f of s.fraud ?? []) await db.fraudSignal.create({ data: { claimId: claim.id, type: f.type, severity: f.severity, message: f.message, evidence: {} } });
  if (s.letterDaysAgo != null && assigneeId) {
    await db.officerAction.create({
      data: { claimId: claim.id, officerId: assigneeId, action: "query", reason: "Discharge summary missing", details: { items: ["discharge_summary"] }, createdAt: daysAgo(s.letterDaysAgo) },
    });
  }
  if (s.core && decidedAt) {
    await db.coreSubmission.create({
      data: {
        claimId: claim.id,
        requestId: `demo-${s.externalId}`,
        decision: s.officerDecision ?? s.decision ?? "approve",
        payablePaise: rupees(s.payable ?? 0),
        remarks: "Demo decision",
        status: s.core.status,
        attempts: s.core.attempts,
        referenceNumber: s.core.referenceNumber,
        coreStatus: s.core.reconciled ? "DECIDED" : null,
        corePayablePaise: s.core.corePayable != null ? rupees(s.core.corePayable) : null,
        submittedAt: s.core.status === "submitted" ? decidedAt : null,
        reconciledAt: s.core.reconciled ? new Date(decidedAt.getTime() + 120_000) : null,
      },
    });
  }
  if (s.deadJob) {
    await db.job.create({
      data: { claimId: claim.id, kind: s.deadJob, status: "dead", attempts: 4, maxAttempts: 4, lastError: s.error ?? "failed", finishedAt: daysAgo(s.receivedDaysAgo - 0.1) },
    });
  }
  await db.auditEvent.create({ data: { claimId: claim.id, actor: "system", type: "claim.received", payload: { source: s.source ?? "upload", seeded: "demo" } } });
  return true;
}

async function main() {
  const target = localDatabase(process.env.DATABASE_URL);
  const baseUrl = values["base-url"] ?? process.env.APP_BASE_URL ?? "http://localhost:3000";
  console.log(`Seeding demo data into ${target}`);
  console.log("Demo users (invite links only for users created now):");
  const users = await seedUsers(baseUrl);
  let created = 0;
  for (const spec of SPECS) if (await seedClaim(spec, users)) created++;
  console.log(`Claims: ${created} created, ${SPECS.length - created} already there.`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());

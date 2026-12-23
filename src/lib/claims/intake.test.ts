import { afterAll, describe, expect, mock, test } from "bun:test";
import { PDFDocument } from "pdf-lib";

mock.module("server-only", () => ({}));
const { db } = await import("@/lib/db");
const { CoreFault } = await import("@/lib/core");
const { addClaimFile, claimTypeOptions, registerClaim, retryClaim, safeFilename, submitClaim, UPLOADING_STAGE } = await import("@/lib/claims/intake");
type Member = import("@/lib/types").Member;

async function makePdf(pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]);
  return doc.save();
}

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(64).fill(7)]);

const MEMBER: Member = {
  policyNumber: "STH2400074",
  plan: "SMART",
  memberName: "Ramesh Kumar",
  age: 46,
  gender: "Male",
  dateOfBirth: "1980-04-12",
  sumInsuredPaise: 50_000_000,
  firstPolicyStartDate: "2022-04-01",
};

const found = { lookupMember: async () => MEMBER };

test("claim types come from the rulesets", () => {
  expect(claimTypeOptions()).toContainEqual({ id: "inpatient", label: "In-patient hospitalisation" });
});

test("browser-supplied file names are cleaned", () => {
  expect(safeFilename("C:\\Users\\a\\bill\u0007.pdf")).toBe("bill.pdf");
  expect(safeFilename("")).toBe("file");
});

// Uses the local Postgres from .env. Claims are never deleted (audit rows hang off them): at the end they are
// moved to source "test", which no officer queue shows.
describe.skipIf(!process.env.DATABASE_URL)("intake (database)", () => {
  const run = crypto.randomUUID().slice(0, 8);
  const claimIds: string[] = [];
  const userIds: string[] = [];
  let n = 0;
  const nextId = () => `TEST-INTAKE-${run}-${n++}`;

  async function makeUser() {
    const u = await db.user.create({ data: { email: `test-intake-${run}-${n++}@example.test`, name: "Test intake", role: "officer", passwordHash: "x" } });
    userIds.push(u.id);
    return u;
  }

  async function register(user: { id: string }, extra: Record<string, unknown> = {}) {
    const res = await registerClaim({ externalId: nextId(), policyNumber: "sth2400074", network: true, ...extra }, user, found);
    claimIds.push(res.claim.id);
    return res;
  }

  afterAll(async () => {
    await db.claim.updateMany({ where: { id: { in: claimIds } }, data: { source: "test" } });
    await db.user.updateMany({ where: { id: { in: userIds } }, data: { active: false } });
  });

  test("register, add three files, submit: the claim queues for reading with all pages stored", async () => {
    const user = await makeUser();
    const reg = await register(user, { intimatedAt: "2026-12-10" });
    expect(reg.member).toMatchObject({ memberName: "Ramesh Kumar", plan: "SMART" });
    expect(reg.policyWarning).toBeNull();

    const draft = await db.claim.findUniqueOrThrow({ where: { id: reg.claim.id } });
    expect(draft).toMatchObject({ status: "queued", stage: UPLOADING_STAGE, source: "upload", policyNumber: "STH2400074" });
    expect(draft.intimatedAt?.toISOString()).toBe("2026-12-10T06:30:00.000Z");

    const pdf = await addClaimFile(reg.claim.id, user, { name: "bills.pdf", bytes: await makePdf(3) });
    const png = await addClaimFile(reg.claim.id, user, { name: "id-card.png", bytes: PNG });
    const jpg = await addClaimFile(reg.claim.id, user, { name: "discharge.jpg", bytes: JPEG });
    expect([pdf.pageCount, png.pageCount, jpg.pageCount]).toEqual([3, 1, 1]);

    const enqueued: unknown[] = [];
    const started = await submitClaim(reg.claim.id, user, { enqueue: async (kind, opts) => void enqueued.push({ kind, ...opts }) });
    expect(started).toMatchObject({ files: 3, pages: 5 });
    expect(enqueued).toEqual([{ kind: "claim.ingest", claimId: reg.claim.id, payload: { files: [] } }]);

    const pages = await db.page.findMany({ where: { claimId: reg.claim.id }, select: { status: true, bytes: true } });
    expect(pages).toHaveLength(5);
    expect(pages.every((p) => p.status === "pending")).toBe(true);
    // The three-page PDF is split at upload, like downloaded files are.
    expect(pages.filter((p) => p.bytes).length).toBe(3);
    const claim = await db.claim.findUniqueOrThrow({ where: { id: reg.claim.id } });
    expect(claim.stage).toBe("queued");

    const types = (await db.auditEvent.findMany({ where: { claimId: reg.claim.id }, orderBy: { createdAt: "asc" } })).map((e) => e.type);
    expect(types).toEqual(["claim.received", "core.policy_fetched", "claim.file_uploaded", "claim.file_uploaded", "claim.file_uploaded", "claim.submitted"]);

    // Once reading has started, the claim takes no more files and cannot be submitted twice.
    await expect(addClaimFile(reg.claim.id, user, { name: "late.png", bytes: PNG })).rejects.toThrow(/already being read/);
    await expect(submitClaim(reg.claim.id, user, { enqueue: async () => {} })).rejects.toThrow(/already being read/);
  });

  test("files are checked: type by content, duplicates, empty, and only the registering officer", async () => {
    const user = await makeUser();
    const reg = await register(user);
    await addClaimFile(reg.claim.id, user, { name: "a.png", bytes: PNG });
    await expect(addClaimFile(reg.claim.id, user, { name: "copy.png", bytes: PNG })).rejects.toThrow("copy.png is the same file as a.png");
    await expect(addClaimFile(reg.claim.id, user, { name: "x.pdf", bytes: new TextEncoder().encode("<svg/>") })).rejects.toMatchObject({ status: 415 });
    await expect(addClaimFile(reg.claim.id, user, { name: "e.pdf", bytes: new Uint8Array() })).rejects.toThrow("e.pdf is empty.");
    const someoneElse = await makeUser();
    await expect(addClaimFile(reg.claim.id, someoneElse, { name: "b.jpg", bytes: JPEG })).rejects.toMatchObject({ status: 403 });
    await expect(submitClaim(reg.claim.id, someoneElse, { enqueue: async () => {} })).rejects.toMatchObject({ status: 403 });
  });

  test("a claim with no files can't be submitted", async () => {
    const user = await makeUser();
    const reg = await register(user);
    await expect(submitClaim(reg.claim.id, user, { enqueue: async () => {} })).rejects.toThrow("Add at least one file");
  });

  test("policy checks: not found stops registration, an unreachable core does not", async () => {
    const user = await makeUser();
    const id = nextId();
    const notFound = { lookupMember: async () => Promise.reject(new CoreFault({ code: "POLICY_NOT_FOUND", faultcode: "soap:Client", faultstring: "no such policy", httpStatus: 500, operation: "GetPolicy" })) };
    await expect(registerClaim({ externalId: id, policyNumber: "STH0000000" }, user, notFound)).rejects.toMatchObject({ status: 422, field: "policyNumber" });
    expect(await db.claim.findUnique({ where: { externalId: id } })).toBeNull();

    const down = { lookupMember: async () => Promise.reject(new Error("ECONNREFUSED")) };
    const res = await registerClaim({ externalId: id, policyNumber: "STH2400074" }, user, down);
    claimIds.push(res.claim.id);
    expect(res.member).toBeNull();
    expect(res.policyWarning).toMatch(/Couldn't reach the core system/);
  });

  test("duplicate claim ids and bad input are refused with the field", async () => {
    const user = await makeUser();
    const reg = await register(user);
    await expect(registerClaim({ externalId: reg.claim.externalId, policyNumber: "STH2400074" }, user, found)).rejects.toMatchObject({ status: 409, field: "externalId" });
    await expect(registerClaim({ externalId: "bad id!", policyNumber: "X" }, user, found)).rejects.toMatchObject({ field: "externalId" });
    await expect(registerClaim({ externalId: nextId(), policyNumber: "X", claimType: "space_travel" }, user, found)).rejects.toMatchObject({ field: "claimType" });
    await expect(registerClaim({ externalId: nextId(), policyNumber: "X", intimatedAt: "2099-01-01" }, user, found)).rejects.toMatchObject({ field: "intimatedAt" });
  });

  test("retry re-queues dead jobs once, and only for failed claims", async () => {
    const user = await makeUser();
    const claim = await db.claim.create({ data: { externalId: nextId(), policyNumber: "STH2400074", status: "failed", error: "claim.adjudicate: busy" } });
    claimIds.push(claim.id);
    const job = await db.job.create({ data: { claimId: claim.id, kind: "claim.adjudicate", status: "dead", attempts: 4, lastError: "busy" } });
    const dispatched: string[] = [];
    const deps = { enqueue: async () => {}, dispatch: async (id: string) => void dispatched.push(id) };

    const [first, second] = await Promise.allSettled([retryClaim(claim.id, user, deps), retryClaim(claim.id, user, deps)]);
    expect([first.status, second.status].sort()).toEqual(["fulfilled", "rejected"]);
    expect(dispatched).toEqual([job.id]);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "queued", attempts: 0, lastError: "busy" });
    expect(await db.claim.findUniqueOrThrow({ where: { id: claim.id } })).toMatchObject({ status: "processing", error: null });
    await expect(retryClaim(claim.id, user, deps)).rejects.toMatchObject({ status: 409 });
  });
});

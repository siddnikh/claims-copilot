import "server-only";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { actorFor, type SessionUser } from "@/lib/auth/dal";
import { RULESETS } from "@/lib/adjudication/policies";
import { CoreFault, getPolicy } from "@/lib/core";
import { db } from "@/lib/db";
import { FILE_LIMITS, fileErrorMessage, FileRejected, prepareFile, sha256 } from "@/lib/files";
import { storeDocument } from "@/lib/pipeline";
import { OFFICER_VISIBLE } from "@/lib/claims/queue";
import { dispatch, enqueue } from "@/lib/queue";
import type { Member } from "@/lib/types";
import type { Prisma } from "@/generated/prisma/client";

// Officer uploads reuse the eval hook's pipeline: files are stored as Documents and Pages exactly as ingestFiles
// stores downloads, then claim.ingest (with no URLs) fans the stored pages out to page.extract.

// A registered claim whose files are still arriving. Nothing reads its pages until the officer submits.
export const UPLOADING_STAGE = "uploading";

export class IntakeError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly field?: string,
  ) {
    super(message);
  }
}

export type ClaimTypeOption = { id: string; label: string };

// Every claim type any plan's ruleset is configured for, so a new type in the rulesets shows up here.
export function claimTypeOptions(): ClaimTypeOption[] {
  const seen = new Map<string, string>();
  for (const r of RULESETS) for (const t of r.claimTypes) if (!seen.has(t.id)) seen.set(t.id, t.label);
  return [...seen].map(([id, label]) => ({ id, label }));
}

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export const RegisterSchema = z.object({
  externalId: z
    .string()
    .trim()
    .min(1, "Enter the claim id.")
    .max(64, "Claim ids are at most 64 characters.")
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "Use letters, digits, dot, dash, slash or underscore."),
  policyNumber: z
    .string()
    .trim()
    .min(1, "Enter the policy number.")
    .max(64)
    .transform((s) => s.toUpperCase()),
  claimType: z.string().trim().default("inpatient"),
  network: z.boolean().default(true),
  intimatedAt: z
    .string()
    .trim()
    .regex(isoDate, "Use a date like 2026-12-14.")
    .nullish()
    .transform((v) => v || null),
});

export type RegisterInput = z.input<typeof RegisterSchema>;

export type MemberSummary = { memberName: string; plan: string; age: number; gender: string; sumInsuredPaise: number };

export type RegisterResult = {
  claim: { id: string; externalId: string };
  // Null when the core could not be reached; the pipeline checks the policy again when it reads the claim.
  member: MemberSummary | null;
  policyWarning: string | null;
};

// Injected so tests can run intake without the core system or the job queue.
export type IntakeDeps = {
  lookupMember: (policyNumber: string) => Promise<Member>;
  enqueue: (kind: "claim.ingest", opts: { claimId: string; payload: Prisma.InputJsonValue }) => Promise<unknown>;
  dispatch: (jobId: string) => Promise<void>;
};

const DEFAULT_DEPS: IntakeDeps = { lookupMember: getPolicy, enqueue, dispatch: (id) => dispatch(id) };

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

export function firstIssue(error: z.ZodError): IntakeError {
  const issue = error.issues[0];
  return new IntakeError(issue?.message ?? "Check the form.", 400, issue?.path.join("."));
}

export async function registerClaim(raw: unknown, user: Pick<SessionUser, "id">, deps: Pick<IntakeDeps, "lookupMember"> = DEFAULT_DEPS, now = new Date()): Promise<RegisterResult> {
  const parsed = RegisterSchema.safeParse(raw);
  if (!parsed.success) throw firstIssue(parsed.error);
  const input = parsed.data;
  if (!claimTypeOptions().some((t) => t.id === input.claimType)) throw new IntakeError("Choose a claim type from the list.", 400, "claimType");
  let intimatedAt: Date | null = null;
  if (input.intimatedAt) {
    intimatedAt = new Date(`${input.intimatedAt}T12:00:00+05:30`);
    if (Number.isNaN(intimatedAt.getTime())) throw new IntakeError("Use a date like 2026-12-14.", 400, "intimatedAt");
    if (intimatedAt.getTime() > now.getTime() + 86_400_000) throw new IntakeError("The intimation date can't be in the future.", 400, "intimatedAt");
  }

  const taken = await db.claim.findUnique({ where: { externalId: input.externalId }, select: { id: true } });
  if (taken) throw new IntakeError(`Claim ${input.externalId} is already registered. Open it from the queue instead.`, 409, "externalId");

  // Checked before anything is stored, so a mistyped policy number never becomes a claim.
  let member: Member | null = null;
  let policyWarning: string | null = null;
  try {
    member = await deps.lookupMember(input.policyNumber);
  } catch (err) {
    if (err instanceof CoreFault && err.code === "POLICY_NOT_FOUND") {
      throw new IntakeError(`Policy ${input.policyNumber} was not found in the core system. Check the number on the claim form.`, 422, "policyNumber");
    }
    if (err instanceof CoreFault && !err.retryable) {
      throw new IntakeError(`The core system refused policy ${input.policyNumber}: ${err.faultstring}.`, 422, "policyNumber");
    }
    policyWarning = "Couldn't reach the core system to check the policy. The claim is registered; the policy is checked again when its pages are read.";
  }

  try {
    const claim = await db.claim.create({
      data: {
        externalId: input.externalId,
        policyNumber: input.policyNumber,
        claimType: input.claimType,
        network: input.network,
        intimatedAt,
        source: "upload",
        stage: UPLOADING_STAGE,
        member: member ? (member as unknown as Prisma.InputJsonValue) : undefined,
      },
      select: { id: true, externalId: true },
    });
    await audit(claim.id, actorFor(user), "claim.received", {
      source: "upload",
      registeredBy: user.id,
      claimType: input.claimType,
      network: input.network,
      intimatedAt: input.intimatedAt,
      policyVerified: member !== null,
    });
    if (member) await audit(claim.id, "core", "core.policy_fetched", member as unknown as Prisma.InputJsonValue);
    return {
      claim,
      member: member && { memberName: member.memberName, plan: member.plan, age: member.age, gender: member.gender, sumInsuredPaise: member.sumInsuredPaise },
      policyWarning,
    };
  } catch (err) {
    if (isUniqueViolation(err)) throw new IntakeError(`Claim ${input.externalId} is already registered. Open it from the queue instead.`, 409, "externalId");
    throw err;
  }
}

// Only the officer who registered the claim adds files to it, and only before reading starts.
async function draftFor(claimId: string, user: Pick<SessionUser, "id">) {
  const claim = await db.claim.findFirst({
    where: { id: claimId, source: "upload" },
    select: { id: true, externalId: true, stage: true, status: true },
  });
  if (!claim) throw new IntakeError("Claim not found.", 404);
  const received = await db.auditEvent.findFirst({ where: { claimId, type: "claim.received" }, select: { actor: true } });
  if (received?.actor !== actorFor(user)) throw new IntakeError("Only the officer who registered this claim can add files to it.", 403);
  if (claim.stage !== UPLOADING_STAGE || claim.status !== "queued") {
    throw new IntakeError(`Claim ${claim.externalId} is already being read. Files can't be added now.`, 409);
  }
  return claim;
}

export type StoredFile = { id: string; filename: string; pageCount: number; sizeBytes: number };

export function safeFilename(name: string) {
  const base = name.split(/[\\/]/).pop() ?? "";
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || "file";
}

export async function addClaimFile(claimId: string, user: Pick<SessionUser, "id">, file: { name: string; bytes: Uint8Array }): Promise<StoredFile> {
  const claim = await draftFor(claimId, user);
  const filename = safeFilename(file.name);
  if (file.bytes.byteLength === 0) throw new IntakeError(`${filename} is empty.`);
  if (file.bytes.byteLength > FILE_LIMITS.maxFileBytes) {
    throw new IntakeError(`${filename} is larger than ${FILE_LIMITS.maxFileBytes / 1024 / 1024} MB.`, 413);
  }

  const existing = await db.document.findMany({ where: { claimId }, select: { sha256: true, pageCount: true, filename: true } });
  if (existing.length >= FILE_LIMITS.maxFilesPerClaim) throw new IntakeError(`A claim can have at most ${FILE_LIMITS.maxFilesPerClaim} files.`);
  const hash = sha256(file.bytes);
  const twin = existing.find((d) => d.sha256 === hash);
  if (twin) throw new IntakeError(`${filename} is the same file as ${twin.filename}, which is already attached.`, 409);

  let prepared;
  try {
    prepared = await prepareFile(file.bytes);
  } catch (err) {
    throw new IntakeError(`${filename} can't be read: ${fileErrorMessage(err)}.`, err instanceof FileRejected ? 415 : 400);
  }
  const pages = existing.reduce((n, d) => n + d.pageCount, 0);
  if (pages + prepared.pageCount > FILE_LIMITS.maxPagesPerClaim) {
    throw new IntakeError(`${filename} has ${prepared.pageCount} pages; the claim would go over ${FILE_LIMITS.maxPagesPerClaim} pages.`);
  }

  const doc = await storeDocument(claim.id, filename, file.bytes, prepared);
  await audit(claim.id, actorFor(user), "claim.file_uploaded", { documentId: doc.id, filename, pageCount: doc.pageCount, sizeBytes: doc.sizeBytes, sha256: hash });
  return { id: doc.id, filename: doc.filename, pageCount: doc.pageCount, sizeBytes: doc.sizeBytes };
}

// Starts reading. claim.ingest with no URLs skips downloading and fans the stored pages out.
export async function submitClaim(claimId: string, user: Pick<SessionUser, "id">, deps: Pick<IntakeDeps, "enqueue"> = DEFAULT_DEPS) {
  const claim = await draftFor(claimId, user);
  const docs = await db.document.findMany({ where: { claimId }, select: { pageCount: true } });
  if (docs.length === 0) throw new IntakeError("Add at least one file before starting.");
  const started = await db.claim.updateMany({
    where: { id: claimId, stage: UPLOADING_STAGE, status: "queued" },
    data: { stage: "queued", receivedAt: new Date() },
  });
  if (started.count === 0) throw new IntakeError(`Claim ${claim.externalId} is already being read.`, 409);
  await audit(claimId, actorFor(user), "claim.submitted", { files: docs.length, pages: docs.reduce((n, d) => n + d.pageCount, 0) });
  await deps.enqueue("claim.ingest", { claimId, payload: { files: [] } });
  return { id: claimId, externalId: claim.externalId, files: docs.length, pages: docs.reduce((n, d) => n + d.pageCount, 0) };
}

// ---------- Retry (leads and admins) ----------

// Re-queues the jobs that died, keeping their attempt history in lastError. A failed claim with no dead job
// (or one whose ingest never got that far) is re-ingested: ingest skips stored files and reads only pending pages.
export async function retryClaim(claimId: string, user: Pick<SessionUser, "id">, deps: Pick<IntakeDeps, "enqueue" | "dispatch"> = DEFAULT_DEPS) {
  const claim = await db.claim.findFirst({ where: { ...OFFICER_VISIBLE, id: claimId }, select: { id: true, status: true, externalId: true } });
  if (!claim) throw new IntakeError("Claim not found.", 404);
  if (claim.status !== "failed") throw new IntakeError(`Claim ${claim.externalId} has not failed, so there is nothing to retry.`, 409);

  const flipped = await db.claim.updateMany({
    where: { id: claimId, status: "failed" },
    data: { status: "processing", error: null },
  });
  if (flipped.count === 0) throw new IntakeError("Someone else already retried this claim.", 409);

  const dead = await db.job.findMany({ where: { claimId, status: "dead" }, select: { id: true, kind: true } });
  if (dead.length) {
    await db.job.updateMany({
      where: { id: { in: dead.map((j) => j.id) } },
      data: { status: "queued", attempts: 0, runAfter: new Date(), lockedUntil: null, finishedAt: null },
    });
    for (const j of dead) await deps.dispatch(j.id);
  } else {
    await deps.enqueue("claim.ingest", { claimId, payload: { files: [] } });
  }
  await audit(claimId, actorFor(user), "claim.retried", { jobs: dead.map((j) => ({ id: j.id, kind: j.kind })) });
  return { id: claimId, requeued: dead.length || 1 };
}

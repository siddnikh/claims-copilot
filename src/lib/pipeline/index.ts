import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { enqueue, enqueueMany, registerHandler, runInline, type GiveUpContext, type JobContext } from "@/lib/queue";
import { safeErrorText } from "@/lib/redact";
import {
  download,
  FILE_LIMITS,
  fileErrorMessage,
  FileRejected,
  filenameFromUrl,
  isRetryableFileError,
  pdfSinglePage,
  prepareFile,
  sha256,
  type DownloadOptions,
  type PreparedFile,
} from "@/lib/files";
import { extractPage, ExtractionError } from "@/lib/extraction";
import { processClaim } from "@/lib/pipeline/process";
import { prefetchPolicy } from "@/lib/pipeline/policy";
import "@/lib/core/handlers";
import type { Prisma } from "@/generated/prisma/client";

const DOWNLOAD_CONCURRENCY = 4;
// Pages run in the ingest invocation when they fit comfortably inside one serverless function's time limit.
const INLINE_PAGE_LIMIT = 12;
const INLINE_CONCURRENCY = 8;
// Ingest attempts that may still retry a transient download failure; after that the file is marked failed.
const DOWNLOAD_RETRY_ATTEMPTS = 2;
// sourceUrl of the single placeholder that stands for every file past maxFilesPerClaim.
const EXCESS_FILES_MARKER = "about:excess-files";

async function setStage(claimId: string, stage: string, progress: number) {
  await db.claim.update({ where: { id: claimId }, data: { stage, progress, status: "processing" } });
}

registerHandler("claim.ingest", async ({ claimId, payload, attempt }) => {
  if (!claimId) throw new Error("claim.ingest needs a claim");
  await setStage(claimId, "downloading", 5);
  const claim = await db.claim.findUniqueOrThrow({ where: { id: claimId }, select: { id: true, policyNumber: true, member: true } });
  const policy = prefetchPolicy(claim);

  const urls = (payload.files as string[] | undefined) ?? [];
  const summary = await ingestFiles(claimId, urls, { attempt });
  await audit(claimId, "system", "claim.files_ingested", summary);
  await fanOutPages(claimId);
  await policy;
});

export type IngestSummary = { count: number; stored: number; failed: number };

// Downloads in parallel and stores each file; one bad file becomes a failed page instead of failing the claim.
// Throws only for transient failures on early attempts, after storing everything that succeeded.
export async function ingestFiles(
  claimId: string,
  urls: string[],
  opts: { attempt?: number; download?: DownloadOptions } = {},
): Promise<IngestSummary> {
  const unique = [...new Set(urls)];
  const existing = await db.document.findMany({ where: { claimId }, select: { sourceUrl: true, pageCount: true } });
  const done = new Set(existing.map((d) => d.sourceUrl));
  let pageBudget = FILE_LIMITS.maxPagesPerClaim - existing.reduce((n, d) => n + d.pageCount, 0);
  let stored = 0;
  let failed = 0;
  let transient: unknown = null;

  const accepted = unique.slice(0, FILE_LIMITS.maxFilesPerClaim);
  const excess = unique.length - accepted.length;
  if (excess > 0 && !done.has(EXCESS_FILES_MARKER)) {
    const reason = `claim has more than ${FILE_LIMITS.maxFilesPerClaim} files; ${excess} were not read`;
    await storeFailedFile(claimId, `${excess} files over the limit`, EXCESS_FILES_MARKER, accepted.length, reason);
    failed++;
  }

  const todo = accepted.map((url, index) => ({ url, index })).filter(({ url }) => !done.has(url));
  const work = todo.map(({ url, index }) => async () => {
    const filename = filenameFromUrl(url);
    try {
      const { bytes } = await download(url, opts.download);
      const prepared = await prepareFile(bytes);
      if (prepared.pageCount > pageBudget) {
        throw new FileRejected(`claim would exceed ${FILE_LIMITS.maxPagesPerClaim} pages`);
      }
      pageBudget -= prepared.pageCount;
      await storeDocument(claimId, filename, bytes, prepared, url);
      stored++;
    } catch (err) {
      if (isRetryableFileError(err) && (opts.attempt ?? 1) <= DOWNLOAD_RETRY_ATTEMPTS) {
        transient = err;
        return;
      }
      await storeFailedFile(claimId, filename, url, index, fileErrorMessage(err));
      failed++;
    }
  });
  await runLimited(work, DOWNLOAD_CONCURRENCY);
  if (transient) throw transient;
  return { count: unique.length, stored, failed };
}

async function runLimited(tasks: (() => Promise<void>)[], limit: number) {
  const queue = [...tasks];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let task = queue.shift(); task; task = queue.shift()) await task();
    }),
  );
}

export async function storeDocument(claimId: string, filename: string, bytes: Uint8Array, prepared: PreparedFile, sourceUrl?: string) {
  return db.document.create({
    data: {
      claimId,
      filename,
      sourceUrl,
      mimeType: prepared.mimeType,
      sha256: sha256(bytes),
      sizeBytes: bytes.byteLength,
      bytes: Buffer.from(bytes),
      pageCount: prepared.pageCount,
      pages: {
        create: Array.from({ length: prepared.pageCount }, (_, pageIndex) => ({
          claimId,
          pageIndex,
          bytes: prepared.pages ? Buffer.from(prepared.pages[pageIndex]) : undefined,
        })),
      },
    },
  });
}

// A placeholder document with one failed page, so the workbench shows which file is missing and adjudication sees it.
async function storeFailedFile(claimId: string, filename: string, sourceUrl: string, index: number, reason: string) {
  await db.document.create({
    data: {
      claimId,
      filename,
      sourceUrl,
      mimeType: "application/octet-stream",
      sha256: "",
      sizeBytes: 0,
      bytes: Buffer.alloc(0),
      pageCount: 1,
      pages: { create: [{ claimId, pageIndex: 0, status: "failed", error: reason }] },
    },
  });
  await audit(claimId, "system", "claim.file_failed", { index, filename, reason });
}

export async function fanOutPages(claimId: string) {
  const pages = await db.page.findMany({ where: { claimId, status: "pending" }, select: { id: true } });
  await setStage(claimId, "reading_pages", 15);
  if (pages.length === 0) return maybeAdjudicate(claimId);
  const jobs = await enqueueMany(pages.map((page) => ({ kind: "page.extract" as const, claimId, payload: { pageId: page.id } })));
  if (jobs.length <= INLINE_PAGE_LIMIT) await runInline(jobs.map((j) => j.id), { concurrency: INLINE_CONCURRENCY });
}

// claim.ingest and claim.adjudicate keep the queue's default give-up: the claim is marked failed.
registerHandler("page.extract", extractPageJob, { onGiveUp: giveUpPage });

// Reached when the queue stops retrying a page without the handler having marked it, for example after
// the function was killed on its last attempt. The claim still completes, with this page failed.
export async function giveUpPage({ claimId, payload, error }: Pick<GiveUpContext, "claimId" | "payload" | "error">) {
  if (!claimId) return;
  const pageId = payload.pageId as string;
  const marked = await db.page.updateMany({ where: { id: pageId, status: "pending" }, data: { status: "failed", error } });
  if (marked.count === 1) await audit(claimId, "system", "page.extract_failed", { pageId, error });
  await maybeAdjudicate(claimId);
}

export async function extractPageJob({
  claimId,
  payload,
  attempt,
  maxAttempts = 4,
}: Pick<JobContext, "claimId" | "payload" | "attempt"> & { maxAttempts?: number }) {
  if (!claimId) throw new Error("page.extract needs a claim");
  const pageId = payload.pageId as string;
  const page = await db.page.findUniqueOrThrow({
    where: { id: pageId },
    select: { status: true, pageIndex: true, documentId: true, bytes: true, document: { select: { mimeType: true } } },
  });
  if (page.status !== "pending") return maybeAdjudicate(claimId);

  const mimeType = page.document.mimeType;
  try {
    const bytes = page.bytes ?? (await documentPageBytes(page.documentId, page.pageIndex, mimeType));
    const extraction = await extractPage({ claimId, pageId, mimeType, bytes });
    await db.page.update({
      where: { id: pageId },
      data: {
        status: "done",
        error: null,
        docType: extraction.doc_type,
        confidence: extraction.confidence,
        handwritten: extraction.handwritten,
        language: extraction.language,
        extraction: extraction as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    const error = safeErrorText(err);
    await db.page.update({ where: { id: pageId }, data: { error } });
    const permanent = err instanceof FileRejected || (err instanceof ExtractionError && !err.retryable);
    if (permanent || attempt >= maxAttempts) {
      await db.page.update({ where: { id: pageId }, data: { status: "failed" } });
      await audit(claimId, "system", "page.extract_failed", { pageId, error });
      return maybeAdjudicate(claimId);
    }
    throw err;
  }
  await maybeAdjudicate(claimId);
}

// Pages stored before Page.bytes existed, and single-page files, read from the document.
async function documentPageBytes(documentId: string, pageIndex: number, mimeType: string) {
  const doc = await db.document.findUniqueOrThrow({ where: { id: documentId }, select: { bytes: true } });
  return mimeType === "application/pdf" ? pdfSinglePage(doc.bytes, pageIndex) : doc.bytes;
}

async function maybeAdjudicate(claimId: string) {
  const [total, pending] = await Promise.all([
    db.page.count({ where: { claimId } }),
    db.page.count({ where: { claimId, status: "pending" } }),
  ]);
  const progress = 15 + Math.round((60 * (total - pending)) / Math.max(total, 1));
  if (pending > 0) {
    // Conditional, so a slow page cannot move progress backwards after the claim is already adjudicated.
    await db.claim.updateMany({ where: { id: claimId, stage: "reading_pages" }, data: { progress } });
    return;
  }
  // Only the last finishing page wins this transition, so adjudication is enqueued once.
  const moved = await db.claim.updateMany({
    where: { id: claimId, stage: "reading_pages" },
    data: { stage: "adjudicating", progress: 80 },
  });
  if (moved.count === 1) {
    const job = await enqueue("claim.adjudicate", { claimId });
    await runInline([job.id], { concurrency: 1 });
  }
}

registerHandler("claim.adjudicate", async ({ claimId }) => {
  if (!claimId) throw new Error("claim.adjudicate needs a claim");
  await processClaim(claimId);
});

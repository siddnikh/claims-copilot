import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { enqueue, registerHandler } from "@/lib/queue";
import { download, filenameFromUrl, pdfPageCount, pdfSinglePage, sha256, sniffMime } from "@/lib/files";
import { extractPage } from "@/lib/extraction";
import { processClaim } from "@/lib/pipeline/process";
import "@/lib/core/handlers";
import type { Prisma } from "@/generated/prisma/client";

async function setStage(claimId: string, stage: string, progress: number) {
  await db.claim.update({ where: { id: claimId }, data: { stage, progress, status: "processing" } });
}

registerHandler("claim.ingest", async ({ claimId, payload }) => {
  if (!claimId) throw new Error("claim.ingest needs a claim");
  await setStage(claimId, "downloading", 5);
  const urls = (payload.files as string[] | undefined) ?? [];
  const existing = await db.document.findMany({ where: { claimId }, select: { sourceUrl: true } });
  const done = new Set(existing.map((d) => d.sourceUrl));

  for (const url of urls) {
    if (done.has(url)) continue;
    const { bytes, contentType } = await download(url);
    const filename = filenameFromUrl(url);
    await storeDocument(claimId, filename, bytes, sniffMime(bytes, filename, contentType), url);
  }
  await audit(claimId, "system", "claim.files_ingested", { count: urls.length });
  await fanOutPages(claimId);
});

export async function storeDocument(claimId: string, filename: string, bytes: Uint8Array, mimeType: string, sourceUrl?: string) {
  const pageCount = mimeType === "application/pdf" ? await pdfPageCount(bytes) : 1;
  return db.document.create({
    data: {
      claimId,
      filename,
      sourceUrl,
      mimeType,
      sha256: sha256(bytes),
      sizeBytes: bytes.byteLength,
      bytes: Buffer.from(bytes),
      pageCount,
      pages: { create: Array.from({ length: pageCount }, (_, pageIndex) => ({ claimId, pageIndex })) },
    },
  });
}

export async function fanOutPages(claimId: string) {
  const pages = await db.page.findMany({ where: { claimId, status: "pending" }, select: { id: true } });
  await setStage(claimId, "reading_pages", 15);
  for (const page of pages) await enqueue("page.extract", { claimId, payload: { pageId: page.id } });
  if (pages.length === 0) await maybeAdjudicate(claimId);
}

registerHandler("page.extract", async ({ claimId, payload, attempt }) => {
  if (!claimId) throw new Error("page.extract needs a claim");
  const pageId = payload.pageId as string;
  const page = await db.page.findUniqueOrThrow({ where: { id: pageId }, include: { document: true } });
  if (page.status === "done") return maybeAdjudicate(claimId);

  const doc = page.document;
  const isPdf = doc.mimeType === "application/pdf";
  const bytes = isPdf ? await pdfSinglePage(doc.bytes, page.pageIndex) : doc.bytes;
  try {
    const extraction = await extractPage({ claimId, pageId, mimeType: doc.mimeType, bytes });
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
    await db.page.update({ where: { id: pageId }, data: { error: String(err).slice(0, 1000) } });
    if (attempt >= 4) {
      await db.page.update({ where: { id: pageId }, data: { status: "failed" } });
      await audit(claimId, "system", "page.extract_failed", { pageId, error: String(err).slice(0, 500) });
      return maybeAdjudicate(claimId);
    }
    throw err;
  }
  await maybeAdjudicate(claimId);
});

async function maybeAdjudicate(claimId: string) {
  const [total, pending] = await Promise.all([
    db.page.count({ where: { claimId } }),
    db.page.count({ where: { claimId, status: "pending" } }),
  ]);
  const progress = 15 + Math.round((60 * (total - pending)) / Math.max(total, 1));
  if (pending > 0) {
    await db.claim.update({ where: { id: claimId }, data: { progress } });
    return;
  }
  // Only the last finishing page wins this transition, so adjudication is enqueued once.
  const moved = await db.claim.updateMany({
    where: { id: claimId, stage: "reading_pages" },
    data: { stage: "adjudicating", progress: 80 },
  });
  if (moved.count === 1) await enqueue("claim.adjudicate", { claimId });
}

registerHandler("claim.adjudicate", async ({ claimId }) => {
  if (!claimId) throw new Error("claim.adjudicate needs a claim");
  await processClaim(claimId);
});

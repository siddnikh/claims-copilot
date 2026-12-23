import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { loadAnnotation as loadAdjudicationAnnotation, memberFromCore } from "@/lib/adjudication/fixtures";
import { annotationToExtractions, loadAnnotation, pageKey } from "@/lib/extraction/gold";
import { processClaim } from "@/lib/pipeline/process";
import type { Prisma } from "@/generated/prisma/client";

// Puts one gold claim into the database as if every page had been read perfectly, then runs the real
// merge, fraud and adjudication steps. The member record is stored up front, so no core call is made.
// `notes` lets a caller plant page text (for example an injected instruction) on a chosen page.
export async function insertGoldClaim(goldId: string, opts: { externalId: string; notes?: Record<string, string>; data?: Partial<Prisma.ClaimUncheckedCreateInput> }) {
  const annotation = loadAnnotation(goldId);
  const member = memberFromCore(loadAdjudicationAnnotation(goldId).member);
  const extractions = annotationToExtractions(annotation);
  const claim = await db.claim.create({
    data: { externalId: opts.externalId, policyNumber: annotation.policy_number, status: "processing", member: member as unknown as Prisma.InputJsonValue, ...opts.data },
  });
  const files = [...new Set(annotation.files.map((f) => f.file))];
  for (const file of files) {
    const bytes = Buffer.from(`${opts.externalId}:${file}`);
    const doc = await db.document.create({
      data: { claimId: claim.id, filename: file, mimeType: file.endsWith(".pdf") ? "application/pdf" : "image/jpeg", sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length, bytes },
    });
    for (const f of annotation.files.filter((x) => x.file === file)) {
      const key = pageKey(f.file, f.page);
      const extraction = { ...extractions.get(key)!, notes: opts.notes?.[key] ?? (f as { summary?: string }).summary ?? null };
      await db.page.create({
        data: { claimId: claim.id, documentId: doc.id, pageIndex: f.page - 1, docType: f.doc_type, confidence: extraction.confidence, handwritten: f.handwritten, language: f.language, extraction, status: "done" },
      });
    }
  }
  await processClaim(claim.id);
  return claim.id;
}

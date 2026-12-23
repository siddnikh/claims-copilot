import { authorize } from "@/lib/auth/dal";
import { db } from "@/lib/db";
import { fail } from "@/lib/http";
import { pdfSinglePage } from "@/lib/files";
import { prepareImage } from "@/lib/extraction/image";
import { embeddedPageJpeg } from "@/lib/extraction/pdf-image";

// Serves one page as the same upright JPEG the reading model saw, so highlight boxes line up with it.
// ?original=1 returns the uploaded file itself (the whole document) for "Open original".
export async function GET(request: Request, ctx: RouteContext<"/api/claims/[id]/pages/[pageId]">) {
  const auth = await authorize(request, { capability: "claims.view" });
  if (auth.response) return auth.response;
  const { id, pageId } = await ctx.params;
  const page = await db.page.findFirst({
    where: { id: pageId, claimId: id },
    select: { pageIndex: true, bytes: true, document: { select: { id: true, mimeType: true, sizeBytes: true, filename: true } } },
  });
  if (!page) return fail(404, "Page not found.");
  if (page.document.sizeBytes === 0) return fail(404, "This file could not be downloaded, so there is no page to show.");
  const headers = { "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" };

  if (new URL(request.url).searchParams.get("original") === "1") {
    const doc = await db.document.findUniqueOrThrow({ where: { id: page.document.id }, select: { bytes: true } });
    const safeName = page.document.filename.replace(/[^\w.-]+/g, "_");
    return new Response(new Uint8Array(doc.bytes), {
      headers: { ...headers, "Content-Type": page.document.mimeType, "Content-Disposition": `inline; filename="${safeName}"` },
    });
  }

  let bytes: Uint8Array | null = page.bytes;
  if (!bytes) {
    const doc = await db.document.findUniqueOrThrow({ where: { id: page.document.id }, select: { bytes: true } });
    bytes = page.document.mimeType === "application/pdf" ? await pdfSinglePage(doc.bytes, page.pageIndex) : doc.bytes;
  }
  const source = page.document.mimeType === "application/pdf" ? await embeddedPageJpeg(bytes) : bytes;
  if (!source) return fail(415, "This PDF page has text or drawings, not a single scan, so it cannot be shown as an image. Open the original file instead.");
  try {
    const image = await prepareImage(source);
    return new Response(new Uint8Array(image.bytes), {
      headers: { ...headers, "Content-Type": image.mediaType, "X-Image-Width": String(image.width), "X-Image-Height": String(image.height) },
    });
  } catch (e) {
    return fail(415, `This page could not be shown: ${(e as Error).message}`);
  }
}

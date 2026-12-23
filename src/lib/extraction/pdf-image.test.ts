import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { buildPageContent } from "@/lib/extraction";
import { embeddedPageJpeg } from "@/lib/extraction/pdf-image";

const jpeg = await sharp({ create: { width: 640, height: 900, channels: 3, background: "#f4f1ea" } }).jpeg().toBuffer();

async function scanPdf(decorate?: (doc: PDFDocument, page: ReturnType<PDFDocument["addPage"]>) => Promise<void> | void) {
  const doc = await PDFDocument.create();
  const image = await doc.embedJpg(jpeg);
  const page = doc.addPage([612, 861]);
  page.drawImage(image, { x: 0, y: 0, width: 612, height: 861 });
  await decorate?.(doc, page);
  return doc.save();
}

describe("embeddedPageJpeg", () => {
  test("returns the JPEG of a page that is one full-page image", async () => {
    const out = await embeddedPageJpeg(await scanPdf());
    expect(out).not.toBeNull();
    expect(Buffer.compare(Buffer.from(out!), jpeg)).toBe(0);
  });

  test("refuses a scan with text drawn over it, so an overlay is never dropped", async () => {
    const pdf = await scanPdf(async (doc, page) => {
      page.drawText("Discharge 14/10/2026", { x: 50, y: 50, size: 12, font: await doc.embedFont(StandardFonts.Helvetica) });
    });
    expect(await embeddedPageJpeg(pdf)).toBeNull();
  });

  test("refuses a scan with a vector shape over it", async () => {
    const pdf = await scanPdf((_, page) => page.drawRectangle({ x: 10, y: 10, width: 100, height: 20, color: rgb(1, 1, 1) }));
    expect(await embeddedPageJpeg(pdf)).toBeNull();
  });

  test("refuses an image that does not cover the page, a rotated page, and two pages", async () => {
    const small = await PDFDocument.create();
    small.addPage([612, 861]).drawImage(await small.embedJpg(jpeg), { x: 0, y: 0, width: 300, height: 400 });
    expect(await embeddedPageJpeg(await small.save())).toBeNull();

    const rotated = await PDFDocument.load(await scanPdf());
    rotated.getPage(0).setRotation(degrees(90));
    expect(await embeddedPageJpeg(await rotated.save())).toBeNull();

    const two = await PDFDocument.load(await scanPdf());
    two.addPage();
    expect(await embeddedPageJpeg(await two.save())).toBeNull();
  });

  test("refuses PNG-backed images and garbage", async () => {
    const doc = await PDFDocument.create();
    const png = await sharp(jpeg).png().toBuffer();
    doc.addPage([612, 861]).drawImage(await doc.embedPng(png), { x: 0, y: 0, width: 612, height: 861 });
    expect(await embeddedPageJpeg(await doc.save())).toBeNull();
    expect(await embeddedPageJpeg(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBeNull();
  });

  const packPdf = ["data/pack/claims/CLM001/scan_01.pdf", "data/pack/x/claims/CLM001/scan_01.pdf"].map((p) => join(process.cwd(), p)).find(existsSync);
  test.skipIf(!packPdf)("a real pack scan goes to the model as an image block", async () => {
    const content = await buildPageContent({ mimeType: "application/pdf", bytes: new Uint8Array(readFileSync(packPdf!)) });
    expect(content[0]).toMatchObject({ type: "image", source: { media_type: "image/jpeg" } });
  });

  test("a PDF with an overlay still goes as a document block", async () => {
    const pdf = await scanPdf((_, page) => page.drawRectangle({ x: 10, y: 10, width: 100, height: 20 }));
    const content = await buildPageContent({ mimeType: "application/pdf", bytes: pdf });
    expect(content[0]).toMatchObject({ type: "document", source: { media_type: "application/pdf" } });
  });
});

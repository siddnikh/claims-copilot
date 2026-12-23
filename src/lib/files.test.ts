import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { detectMime, download, FileRejected, prepareFile } from "@/lib/files";
import { SafeFetchError } from "@/lib/net/safe-fetch";

async function makePdf(pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]).drawText(`page ${i + 1}`, { x: 10, y: 100, size: 12 });
  return doc.save();
}

const packPdf = join(process.cwd(), "data", "pack", "claims", "CLM001", "scan_01.pdf");
const hasPack = (() => {
  try {
    readFileSync(packPdf);
    return true;
  } catch {
    return false;
  }
})();

describe("detectMime", () => {
  const bytes = (...b: number[]) => new Uint8Array([...b, ...Array(16).fill(0)]);
  test("accepts PDF, JPEG, PNG and WebP by magic bytes", () => {
    expect(detectMime(new TextEncoder().encode("%PDF-1.7\n"))).toBe("application/pdf");
    expect(detectMime(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("image/jpeg");
    expect(detectMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe("image/png");
    expect(detectMime(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
  });
  test("rejects everything else, whatever the server claims", () => {
    expect(detectMime(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectMime(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(detectMime(new TextEncoder().encode("<html>"))).toBeNull();
    expect(detectMime(new TextEncoder().encode("RIFF\0\0\0\0WAVEfmt "))).toBeNull();
  });
});

describe("prepareFile", () => {
  test("refuses a 10,000-page PDF before splitting any page", async () => {
    const huge = await makePdf(10_000);
    const started = Date.now();
    const err = await prepareFile(huge).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileRejected);
    expect((err as Error).message).toBe("PDF has 10000 pages; the limit is 60");
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 30_000);

  test("splits a multi-page PDF once into single pages", async () => {
    const prepared = await prepareFile(await makePdf(3));
    expect(prepared).toMatchObject({ mimeType: "application/pdf", pageCount: 3 });
    expect(prepared.pages).toHaveLength(3);
    for (const page of prepared.pages!) expect((await PDFDocument.load(page)).getPageCount()).toBe(1);
  });

  test("rejects corrupt PDFs and unknown types", async () => {
    await expect(prepareFile(new TextEncoder().encode("%PDF-1.4\nthis is not a pdf"))).rejects.toThrow("PDF could not be parsed");
    await expect(prepareFile(new TextEncoder().encode("<svg/>"))).rejects.toThrow(/unsupported file type/);
  });

  test.skipIf(!hasPack)("keeps a single-page pack scan as is", async () => {
    const prepared = await prepareFile(new Uint8Array(readFileSync(packPdf)));
    expect(prepared).toEqual({ mimeType: "application/pdf", pageCount: 1, pages: null });
  });
});

describe("download", () => {
  const counts: Record<string, number> = {};
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname;
      counts[path] = (counts[path] ?? 0) + 1;
      if (path === "/big") return new Response(new Uint8Array(3 * 1024 * 1024));
      if (path === "/busy") return new Response("", { status: 503 });
      if (path === "/gone") return new Response("", { status: 404 });
      return new Response("ok");
    },
  });
  afterAll(() => server.stop(true));
  const base = `http://127.0.0.1:${server.port}`;
  const opts = { allowAddress: (ip: string) => ip === "127.0.0.1", backoffMs: 1, attempts: 3 };

  test("aborts an oversized body and does not retry it", async () => {
    const err = await download(`${base}/big`, { ...opts, maxBytes: 1024 * 1024 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SafeFetchError);
    expect((err as SafeFetchError).code).toBe("too_large");
    expect(counts["/big"]).toBe(1);
  });

  test("retries transient errors only", async () => {
    await download(`${base}/busy`, opts).catch(() => null);
    await download(`${base}/gone`, opts).catch(() => null);
    expect(counts["/busy"]).toBe(3);
    expect(counts["/gone"]).toBe(1);
  });

  test("refuses private addresses by default", async () => {
    const err = await download(`${base}/ok`, { attempts: 1 }).catch((e: unknown) => e);
    expect((err as SafeFetchError).code).toBe("blocked_address");
    expect(counts["/ok"]).toBeUndefined();
  });
});

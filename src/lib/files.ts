import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function sniffMime(bytes: Uint8Array, filename = "", headerType?: string | null): string {
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "application/pdf";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57) return "image/webp";
  if (headerType && headerType !== "application/octet-stream") return headerType.split(";")[0];
  if (/\.pdf$/i.test(filename)) return "application/pdf";
  return "image/jpeg";
}

export async function pdfPageCount(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPageCount();
}

export async function pdfSinglePage(bytes: Uint8Array, pageIndex: number) {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  if (src.getPageCount() === 1) return bytes;
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(src, [pageIndex]);
  out.addPage(page);
  return out.save();
}

export async function download(url: string, attempts = 3): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
      return { bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get("content-type") };
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
    }
  }
  throw lastError;
}

export const filenameFromUrl = (url: string) => decodeURIComponent(new URL(url).pathname.split("/").pop() || "file");

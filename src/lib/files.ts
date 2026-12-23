import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { safeFetch, SafeFetchError, type SafeFetchOptions } from "@/lib/net/safe-fetch";

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const FILE_LIMITS = {
  maxFileBytes: 25 * 1024 * 1024,
  maxPagesPerDoc: 60,
  maxPagesPerClaim: 80,
  maxFilesPerClaim: 40,
} as const;

export const ALLOWED_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
export type AllowedMime = (typeof ALLOWED_MIME_TYPES)[number];

// A file we will not process. Never retried; the message is safe to store and show.
export class FileRejected extends Error {
  readonly retryable = false;
  constructor(message: string) {
    super(message);
    this.name = "FileRejected";
  }
}

// Magic bytes only: the remote Content-Type and filename are attacker-controlled and would steer sharp to any loader.
export function detectMime(bytes: Uint8Array): AllowedMime | null {
  const at = (i: number, ...sig: number[]) => sig.every((b, j) => bytes[i + j] === b);
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

// For trusted local files (scripts). Ingest of remote files uses detectMime and rejects unknown types.
export function sniffMime(bytes: Uint8Array, filename = ""): string {
  return detectMime(bytes) ?? (/\.pdf$/i.test(filename) ? "application/pdf" : "image/jpeg");
}

// pdf-lib parses lazily: a broken page tree loads fine and only throws when pages are counted.
async function loadPdf(bytes: Uint8Array) {
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    return { doc, pageCount: doc.getPageCount() };
  } catch {
    throw new FileRejected("PDF could not be parsed");
  }
}

export async function pdfPageCount(bytes: Uint8Array) {
  return (await loadPdf(bytes)).pageCount;
}

export async function pdfSinglePage(bytes: Uint8Array, pageIndex: number) {
  const { doc: src, pageCount } = await loadPdf(bytes);
  if (pageCount === 1) return bytes;
  const out = await PDFDocument.create();
  const [page] = await out.copyPages(src, [pageIndex]);
  out.addPage(page);
  return out.save();
}

export type PreparedFile = { mimeType: AllowedMime; pageCount: number; pages: Uint8Array[] | null };

// Parses a PDF once and splits it into single pages; refuses oversized page trees before any copying.
// `pages` is null for single-page files: the document bytes are the page bytes.
export async function prepareFile(bytes: Uint8Array, maxPages: number = FILE_LIMITS.maxPagesPerDoc): Promise<PreparedFile> {
  const mimeType = detectMime(bytes);
  if (!mimeType) throw new FileRejected("unsupported file type (only PDF, JPEG, PNG and WebP are accepted)");
  if (mimeType !== "application/pdf") return { mimeType, pageCount: 1, pages: null };

  const { doc: src, pageCount } = await loadPdf(bytes);
  if (pageCount === 0) throw new FileRejected("PDF has no pages");
  if (pageCount > maxPages) throw new FileRejected(`PDF has ${pageCount} pages; the limit is ${maxPages}`);
  if (pageCount === 1) return { mimeType, pageCount, pages: null };

  const pages: Uint8Array[] = [];
  try {
    for (let i = 0; i < pageCount; i++) {
      const out = await PDFDocument.create();
      const [page] = await out.copyPages(src, [i]);
      out.addPage(page);
      pages.push(await out.save());
    }
  } catch {
    throw new FileRejected("PDF page could not be split");
  }
  return { mimeType, pageCount, pages };
}

export type DownloadOptions = Partial<Pick<SafeFetchOptions, "maxBytes" | "timeoutMs" | "allowAddress" | "allowPrivate" | "resolve">> & {
  attempts?: number;
  backoffMs?: number;
};

export async function download(url: string, opts: DownloadOptions = {}): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  const { attempts = 2, backoffMs = 1000, maxBytes = FILE_LIMITS.maxFileBytes, timeoutMs = 60_000, ...rest } = opts;
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await safeFetch(url, { ...rest, maxBytes, timeoutMs });
      return { bytes: res.bytes, contentType: res.contentType };
    } catch (err) {
      lastError = err;
      if (err instanceof SafeFetchError && !err.retryable) break;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, backoffMs * 2 ** i));
    }
  }
  throw lastError;
}

export const isRetryableFileError = (err: unknown) => !(err instanceof FileRejected) && !(err instanceof SafeFetchError && !err.retryable);

// Stored on the claim and in audit rows, so it never carries the URL or a stack.
export function fileErrorMessage(err: unknown): string {
  if (err instanceof FileRejected || err instanceof SafeFetchError) return err.message;
  return "file could not be processed";
}

export function filenameFromUrl(url: string) {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "file").slice(0, 200);
  } catch {
    return "file";
  }
}

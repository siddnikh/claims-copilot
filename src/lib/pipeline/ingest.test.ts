import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { db } from "@/lib/db";
import { cleanupTestClaims } from "@/lib/testing/claims";
import { configureCore } from "@/lib/core";
import { MockCore } from "@/lib/core/testing/mock-core";
import { extractPageJob, fanOutPages, giveUpPage, ingestFiles } from "@/lib/pipeline";

// Uses the local Postgres from .env; every claim created here is a TEST-INGEST- claim deleted afterwards.
async function makePdf(pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]);
  return doc.save();
}

const packJpg = join(process.cwd(), "data", "pack", "claims", "CLM001", "IMG_4265.jpg");
const jpeg = (() => {
  try {
    return new Uint8Array(readFileSync(packJpg));
  } catch {
    return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array(64).fill(1)]);
  }
})();

const files: Record<string, Uint8Array> = {
  "/photo.jpg": jpeg,
  "/three.pdf": await makePdf(3),
  "/huge.pdf": await makePdf(10_000),
  "/fifty-a.pdf": await makePdf(50),
  "/fifty-b.pdf": await makePdf(50),
  "/drawing.svg": new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'),
};
let busyHits = 0;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/to-metadata") return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    if (path === "/busy") {
      busyHits++;
      return new Response("", { status: 503 });
    }
    const body = files[path];
    return body ? new Response(body.slice()) : new Response("", { status: 404 });
  },
});
const mock = MockCore.start();
const base = `http://127.0.0.1:${server.port}`;
const download = { allowAddress: (ip: string) => ip === "127.0.0.1", backoffMs: 1 };
const created: string[] = [];

afterAll(async () => {
  server.stop(true);
  mock.stop();
  if (created.length) await cleanupTestClaims({ id: { in: created } });
});

async function makeClaim(data: { stage?: string; progress?: number; status?: "processing" | "ready" } = {}) {
  const claim = await db.claim.create({ data: { externalId: `TEST-INGEST-${crypto.randomUUID()}`, policyNumber: "STH2400074", ...data } });
  created.push(claim.id);
  return claim;
}

const docsOf = (claimId: string) =>
  db.document.findMany({ where: { claimId }, include: { pages: { orderBy: { pageIndex: "asc" } } }, orderBy: { createdAt: "asc" } });

describe.skipIf(!process.env.DATABASE_URL)("ingestFiles", () => {
  test("one bad file degrades the claim; a 10,000-page PDF never creates its pages", async () => {
    const claim = await makeClaim();
    const urls = ["/photo.jpg", "/three.pdf", "/huge.pdf", "/missing.pdf", "/drawing.svg", "/to-metadata"].map((p) => base + p);
    const summary = await ingestFiles(claim.id, urls, { attempt: 1, download });
    expect(summary).toEqual({ count: 6, stored: 2, failed: 4 });

    const docs = await docsOf(claim.id);
    const byName = Object.fromEntries(docs.map((d) => [d.filename, d]));
    expect(byName["photo.jpg"]).toMatchObject({ mimeType: "image/jpeg", pageCount: 1 });
    expect(byName["photo.jpg"].pages[0]).toMatchObject({ status: "pending", bytes: null });

    expect(byName["three.pdf"].pages.map((p) => p.status)).toEqual(["pending", "pending", "pending"]);
    for (const page of byName["three.pdf"].pages) {
      expect(page.bytes).not.toBeNull();
      expect((await PDFDocument.load(page.bytes!)).getPageCount()).toBe(1);
    }

    expect(byName["huge.pdf"].pages).toHaveLength(1);
    expect(byName["huge.pdf"].pages[0]).toMatchObject({ status: "failed", error: "PDF has 10000 pages; the limit is 60" });
    expect(byName["missing.pdf"].pages[0]).toMatchObject({ status: "failed", error: "file download failed (http 404)" });
    expect(byName["drawing.svg"].pages[0].error).toMatch(/unsupported file type/);
    expect(byName["to-metadata"].pages[0].error).toBe("file host resolves to a private or reserved address");
    expect(await db.page.count({ where: { claimId: claim.id } })).toBe(1 + 3 + 4);

    const events = await db.auditEvent.findMany({ where: { claimId: claim.id, type: "claim.file_failed" } });
    expect(events).toHaveLength(4);
    expect(JSON.stringify(events)).not.toContain("127.0.0.1");
  }, 30_000);

  test("a claim over the page cap keeps the files that fit", async () => {
    const claim = await makeClaim();
    await ingestFiles(claim.id, [`${base}/fifty-a.pdf`], { attempt: 1, download });
    await ingestFiles(claim.id, [`${base}/fifty-a.pdf`, `${base}/fifty-b.pdf`], { attempt: 1, download });
    const docs = await docsOf(claim.id);
    expect(docs.map((d) => [d.filename, d.pages.length])).toEqual([
      ["fifty-a.pdf", 50],
      ["fifty-b.pdf", 1],
    ]);
    expect(docs[1].pages[0]).toMatchObject({ status: "failed", error: "claim would exceed 80 pages" });
  });

  test("files past the per-claim file cap collapse into one failed placeholder", async () => {
    const claim = await makeClaim();
    const urls = Array.from({ length: 45 }, (_, i) => `${base}/missing-${i}.pdf`);
    const summary = await ingestFiles(claim.id, urls, { attempt: 9, download });
    expect(summary).toEqual({ count: 45, stored: 0, failed: 41 });
    const placeholder = await db.document.findFirstOrThrow({ where: { claimId: claim.id, sourceUrl: "about:excess-files" }, include: { pages: true } });
    expect(placeholder.pages[0].error).toBe("claim has more than 40 files; 5 were not read");
  });

  test("a transient failure retries the job early and becomes a failed page late", async () => {
    const claim = await makeClaim();
    const urls = [`${base}/photo.jpg`, `${base}/busy`];
    await expect(ingestFiles(claim.id, urls, { attempt: 1, download })).rejects.toThrow("file download failed (http 503)");
    expect((await docsOf(claim.id)).map((d) => d.filename)).toEqual(["photo.jpg"]);

    const hitsBefore = busyHits;
    const summary = await ingestFiles(claim.id, urls, { attempt: 3, download });
    expect(summary).toEqual({ count: 2, stored: 0, failed: 1 });
    expect(busyHits - hitsBefore).toBe(2);
    expect((await docsOf(claim.id)).map((d) => [d.filename, d.pages[0].status])).toEqual([
      ["photo.jpg", "pending"],
      ["busy", "failed"],
    ]);
  });
});

describe.skipIf(!process.env.DATABASE_URL)("page fan-out", () => {
  test("a claim whose every file failed is still adjudicated, not failed", async () => {
    configureCore({ url: mock.url, username: "sandbox", password: "starr-sandbox", timeoutMs: 2_000 });
    const claim = await makeClaim({ status: "processing" });
    await ingestFiles(claim.id, [`${base}/missing.pdf`], { attempt: 9, download });
    await fanOutPages(claim.id);
    // Queue tests in other files sweep due jobs globally, so the adjudication job may finish in their process.
    let after = await db.claim.findUniqueOrThrow({ where: { id: claim.id } });
    for (let i = 0; i < 50 && after.status !== "ready"; i++) {
      await Bun.sleep(100);
      after = await db.claim.findUniqueOrThrow({ where: { id: claim.id } });
    }
    expect(after).toMatchObject({ status: "ready", stage: "ready", progress: 100 });
    expect(after.decision).not.toBeNull();
  }, 20_000);

  test("giving up on a page marks it failed and the claim still completes as a query", async () => {
    configureCore({ url: mock.url, username: "sandbox", password: "starr-sandbox", timeoutMs: 2_000 });
    const claim = await makeClaim({ status: "processing" });
    await ingestFiles(claim.id, [`${base}/photo.jpg`], { attempt: 1, download });
    await db.claim.update({ where: { id: claim.id }, data: { stage: "reading_pages" } });
    const page = await db.page.findFirstOrThrow({ where: { claimId: claim.id, status: "pending" } });

    await giveUpPage({ claimId: claim.id, payload: { pageId: page.id }, error: "Error: run did not finish before its lock expired" });

    expect(await db.page.findUniqueOrThrow({ where: { id: page.id } })).toMatchObject({ status: "failed" });
    const after = await db.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(after).toMatchObject({ status: "ready", decision: "query" });
    const events = await db.auditEvent.findMany({ where: { claimId: claim.id, type: "page.extract_failed" } });
    expect(events.map((e) => e.payload)).toEqual([{ pageId: page.id, error: "Error: run did not finish before its lock expired" }]);
  });

  test("a late page cannot move progress back after the claim is ready", async () => {
    const claim = await makeClaim({ status: "ready", stage: "ready", progress: 100 });
    await ingestFiles(claim.id, [`${base}/photo.jpg`, `${base}/missing.pdf`], { attempt: 9, download });
    const failed = await db.page.findFirstOrThrow({ where: { claimId: claim.id, status: "failed" } });
    await extractPageJob({ claimId: claim.id, payload: { pageId: failed.id }, attempt: 1 });
    expect(await db.claim.findUniqueOrThrow({ where: { id: claim.id } })).toMatchObject({ stage: "ready", progress: 100 });
  });
});

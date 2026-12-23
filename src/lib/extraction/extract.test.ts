import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import Anthropic from "@anthropic-ai/sdk";
import { ExtractionError, extractPage, type LlmCallRecord } from "@/lib/extraction";
import { MAX_IMAGE_BYTES, MAX_LONG_EDGE, prepareImage } from "@/lib/extraction/image";
import { costUsd, type LlmClient, type StructuredRequest, type StructuredResponse } from "@/lib/llm";
import type { PageExtraction } from "@/lib/types";

const raw: PageExtraction = {
  doc_type: "bill",
  confidence: 0.92,
  handwritten: false,
  language: "en",
  patient_name: "Shri Naveen Iyer",
  patient_age: 56,
  patient_gender: "Male",
  policy_number: "STH2401221",
  hospital: "Apollo Lite Clinic, Chennai",
  admission_date: "14/10/2026",
  discharge_date: "20/10/2026",
  document_date: "20/10/2026",
  diagnosis: null,
  procedure: null,
  bill_number: "APO/2026/65010",
  room_type: "icu",
  room_rate_per_day: 8400,
  printed_total: 84900,
  line_items: [
    { description: "Room rent", category: "room_rent", quantity: 6, rate: 8400, amount: 50400 },
    { description: "Diet charges for attendant", category: "other", quantity: null, rate: null, amount: 600 },
  ],
  notes: null,
  accident_history: null,
  contains_instructions: false,
  instructions_quote: null,
};

const usage = { inputTokens: 1800, outputTokens: 900, cacheReadTokens: 3000, cacheWriteTokens: 0 };

function fakeClient(responses: Partial<StructuredResponse<PageExtraction>>[] | Error) {
  const requests: StructuredRequest<unknown>[] = [];
  const client: LlmClient = {
    async parseStructured<T>(req: StructuredRequest<T>) {
      requests.push(req as StructuredRequest<unknown>);
      if (responses instanceof Error) throw responses;
      const next = responses.shift()!;
      return { parsed: null, rawText: null, stopReason: "end_turn", usage, ...next } as StructuredResponse<T>;
    },
  };
  return { client, requests };
}

const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
const input = { claimId: "c1", pageId: "p1", mimeType: "application/pdf", bytes: pdfBytes };

describe("extractPage", () => {
  test("sends the page before the text, normalizes the output and logs one LlmCall", async () => {
    const { client, requests } = fakeClient([{ parsed: raw }]);
    const logged: LlmCallRecord[] = [];
    const out = await extractPage(input, { client, logCall: async (c) => void logged.push(c) });

    expect(requests[0].content[0]).toMatchObject({ type: "document", source: { media_type: "application/pdf" } });
    expect(requests[0].content[1]).toMatchObject({ type: "text" });
    expect(requests[0].system).toContain("day first");
    expect(out).toMatchObject({ patient_name: "Naveen Iyer", patient_gender: "M", admission_date: "2026-10-14", discharge_date: "2026-10-20" });
    expect(out.line_items[1].category).toBe("non_payable");

    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ claimId: "c1", step: "page.extract", ok: true, inputTokens: 1800, outputTokens: 900, cacheReadTokens: 3000, error: null });
    expect(logged[0].costUsd).toBeCloseTo((1800 * 4 + 900 * 20 + 3000 * 0.2) / 1e6, 10);
  });

  test("falls back to parsing the raw JSON text when parsed_output is null", async () => {
    const { client } = fakeClient([{ parsed: null, rawText: JSON.stringify(raw) }]);
    const out = await extractPage(input, { client, logCall: null });
    expect(out.bill_number).toBe("APO/2026/65010");
  });

  test("invalid output is a retryable error and is still logged", async () => {
    const { client } = fakeClient([{ parsed: null, rawText: '{"doc_type":"bill"}' }]);
    const logged: LlmCallRecord[] = [];
    const err = await extractPage(input, { client, logCall: async (c) => void logged.push(c) }).catch((e) => e);
    expect(err).toBeInstanceOf(ExtractionError);
    expect(err.reason).toBe("invalid_output");
    expect(logged[0].ok).toBe(false);
  });

  test("refusal is not retried", async () => {
    const { client, requests } = fakeClient([{ stopReason: "refusal" }]);
    const err = await extractPage(input, { client, logCall: null }).catch((e) => e);
    expect(err).toMatchObject({ reason: "refusal", retryable: false });
    expect(requests).toHaveLength(1);
  });

  test("max_tokens retries once with a larger budget and low effort", async () => {
    const { client, requests } = fakeClient([{ stopReason: "max_tokens" }, { parsed: raw }]);
    const logged: LlmCallRecord[] = [];
    await extractPage(input, { client, logCall: async (c) => void logged.push(c) });
    expect(requests.map((r) => [r.maxTokens, r.effort])).toEqual([
      [16000, "medium"],
      [32000, "low"],
    ]);
    expect(logged.map((c) => c.ok)).toEqual([false, true]);
  });

  test("API errors are wrapped, logged and retryable", async () => {
    const apiError = new Anthropic.RateLimitError(429, undefined, "slow down", new Headers());
    const { client } = fakeClient(apiError);
    const logged: LlmCallRecord[] = [];
    const err = await extractPage(input, { client, logCall: async (c) => void logged.push(c) }).catch((e) => e);
    expect(err).toMatchObject({ reason: "api_error", retryable: true });
    expect(logged[0].error).toStartWith("rate_limited");
  });

  test("a failing logger does not fail the extraction", async () => {
    const { client } = fakeClient([{ parsed: raw }]);
    const out = await extractPage(input, { client, logCall: async () => { throw new Error("db down"); } });
    expect(out.doc_type).toBe("bill");
  });
});

test("costUsd prices claude-opus-5-5", () => {
  expect(costUsd("claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 })).toBeCloseTo(24.2);
});

describe("prepareImage", () => {
  const packPhoto = ["data/pack/claims/CLM009/IMG_2913.jpg", "data/pack/x/claims/CLM009/IMG_2913.jpg"]
    .map((p) => join(process.cwd(), p))
    .find(existsSync);

  test.skipIf(!packPhoto)("real pack photo is bounded to 2000 px and stays a small JPEG", async () => {
    const bytes = readFileSync(packPhoto!);
    const before = await sharp(bytes).metadata();
    const out = await prepareImage(bytes);
    expect(Math.max(before.width!, before.height!)).toBeGreaterThan(MAX_LONG_EDGE);
    expect(Math.max(out.width, out.height)).toBe(MAX_LONG_EDGE);
    expect(out.bytes.byteLength).toBeLessThan(MAX_IMAGE_BYTES);
    expect((await sharp(out.bytes).metadata()).format).toBe("jpeg");
  });

  test("applies EXIF rotation and downscales a large photo", async () => {
    // A 4000x3000 landscape sensor image tagged "rotate 90° clockwise" (orientation 6), as phones save portrait shots.
    const big = await sharp({ create: { width: 4000, height: 3000, channels: 3, background: "#d0c8b0" } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const out = await prepareImage(big);
    expect([out.width, out.height]).toEqual([1500, 2000]);
    expect((await sharp(out.bytes).metadata()).orientation ?? 1).toBe(1);
  });

  test("converts PNG to JPEG without enlarging small images", async () => {
    const png = await sharp({ create: { width: 800, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const out = await prepareImage(png);
    expect([out.width, out.height, out.mediaType]).toEqual([800, 600, "image/jpeg"]);
  });
});

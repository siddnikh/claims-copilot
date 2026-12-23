import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { ExtractionError, escalationReasons, extractPage, extractPageWithModel, MAX_SCHEMA_UNIONS, PageExtractionWireSchema, type LlmCallRecord } from "@/lib/extraction";
import { MAX_IMAGE_BYTES, MAX_LONG_EDGE, prepareImage } from "@/lib/extraction/image";
import { normalizeExtraction } from "@/lib/extraction/normalize";
import { costUsd, type LlmClient, type StructuredRequest, type StructuredResponse } from "@/lib/llm";
import { PageExtractionSchema, type PageExtraction } from "@/lib/types";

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

// Lines add up to the printed total and confidence is high: a page that needs no second read.
const cleanBill: PageExtraction = { ...raw, printed_total: 51000 };

const lowFirst = { effort: "low" as const, escalationEffort: "medium" as const };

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
    const { client, requests } = fakeClient([{ parsed: cleanBill }]);
    const logged: LlmCallRecord[] = [];
    const out = await extractPage(input, { client, logCall: async (c) => void logged.push(c) });

    expect(requests[0].content[0]).toMatchObject({ type: "document", source: { media_type: "application/pdf" } });
    expect(requests[0].content[1]).toMatchObject({ type: "text" });
    expect(requests[0].system).toContain("day first");
    expect(out).toMatchObject({ patient_name: "Naveen Iyer", patient_gender: "M", admission_date: "2026-10-14", discharge_date: "2026-10-20" });
    expect(out.line_items[1].category).toBe("non_payable");

    expect(logged).toHaveLength(1);
    expect(requests[0].effort).toBe("medium");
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
    const { client, requests } = fakeClient([{ stopReason: "max_tokens" }, { parsed: cleanBill }]);
    const logged: LlmCallRecord[] = [];
    await extractPage(input, { client, logCall: async (c) => void logged.push(c) });
    expect(requests.map((r) => [r.maxTokens, r.effort])).toEqual([
      [16000, "medium"],
      [32000, "low"],
    ]);
    expect(logged.map((c) => [c.step, c.ok])).toEqual([
      ["page.extract", false],
      ["page.extract.retry", true],
    ]);
  });

  test("a bill whose lines do not add up is re-read at medium and the re-read wins", async () => {
    const reread = { ...raw, line_items: [...raw.line_items, { description: "Pharmacy", category: "pharmacy" as const, quantity: null, rate: null, amount: 33900 }] };
    const { client, requests } = fakeClient([{ parsed: raw }, { parsed: reread }]);
    const logged: LlmCallRecord[] = [];
    const out = await extractPage(input, { client, ...lowFirst, logCall: async (c) => void logged.push(c) });
    expect(requests.map((r) => r.effort)).toEqual(["low", "medium"]);
    expect(logged.map((c) => c.step)).toEqual(["page.extract", "page.extract.escalate"]);
    expect(out.line_items).toHaveLength(3);
  });

  test("a failed re-read falls back to the first read", async () => {
    const { client } = fakeClient([{ parsed: raw }, { stopReason: "max_tokens" }]);
    const { extraction, calls, escalation } = await extractPageWithModel(input, { client, ...lowFirst });
    expect(escalation).toEqual(["line_sum_mismatch"]);
    expect(calls.map((c) => [c.step, c.ok])).toEqual([
      ["page.extract", true],
      ["page.extract.escalate", false],
    ]);
    expect(extraction.printed_total).toBe(84900);
  });

  test("a refusal on the re-read is not swallowed", async () => {
    const { client } = fakeClient([{ parsed: raw }, { stopReason: "refusal" }]);
    const err = await extractPageWithModel(input, { client, ...lowFirst }).catch((e) => e);
    expect(err).toMatchObject({ reason: "refusal", retryable: false });
    expect(err.calls).toHaveLength(2);
  });

  test("no re-read by default, at the escalation effort, or with escalation off", async () => {
    for (const deps of [{}, { effort: "medium" as const, escalationEffort: "medium" as const }, { effort: "low" as const, escalationEffort: null }]) {
      const { client, requests } = fakeClient([{ parsed: raw }]);
      const { escalation } = await extractPageWithModel(input, { client, ...deps });
      expect([requests.length, escalation]).toEqual([1, []]);
    }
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
    const { client } = fakeClient([{ parsed: cleanBill }]);
    const out = await extractPage(input, { client, logCall: async () => { throw new Error("db down"); } });
    expect(out.doc_type).toBe("bill");
  });
});

describe("escalationReasons", () => {
  const page = (over: Partial<PageExtraction>) => normalizeExtraction({ ...cleanBill, ...over });
  test("a clean bill passes", () => expect(escalationReasons(page({}))).toEqual([]));
  test("sum mismatch beyond one rupee", () => {
    expect(escalationReasons(page({ printed_total: 51000.9 }))).toEqual([]);
    expect(escalationReasons(page({ printed_total: 51002 }))).toEqual(["line_sum_mismatch"]);
  });
  test("low confidence", () => expect(escalationReasons(page({ confidence: 0.6 }))).toEqual(["low_confidence"]));
  test("bill without lines or total", () => {
    expect(escalationReasons(page({ line_items: [] }))).toEqual(["no_line_items"]);
    expect(escalationReasons(page({ printed_total: null }))).toEqual(["missing:printed_total"]);
  });
  test("discharge summary missing its dates", () => {
    const discharge = page({ doc_type: "discharge", line_items: [], printed_total: null, diagnosis: "Pneumonia", discharge_date: null });
    expect(escalationReasons(discharge)).toEqual(["missing:discharge_date"]);
  });
  test("other page types have no required fields", () => {
    expect(escalationReasons(page({ doc_type: "prescription", patient_name: null, line_items: [], printed_total: null }))).toEqual([]);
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

  test("passes an upright, in-limit JPEG through byte for byte", async () => {
    const jpeg = await sharp({ create: { width: 1200, height: 1600, channels: 3, background: "#e0e0e0" } }).jpeg({ quality: 90 }).toBuffer();
    const out = await prepareImage(jpeg);
    expect(out.passthrough).toBe(true);
    expect(Buffer.compare(out.bytes, jpeg)).toBe(0);
  });

  test.skipIf(!packPhoto)("pack photos still prepare under the stricter decoder", async () => {
    const dir = join(packPhoto!, "..", "..");
    const { readdirSync } = await import("node:fs");
    const photos = readdirSync(dir).flatMap((c) => readdirSync(join(dir, c)).filter((f) => f.endsWith(".jpg")).map((f) => join(dir, c, f)));
    expect(photos.length).toBeGreaterThan(100);
    for (const photo of photos.filter((_, i) => i % 7 === 0)) {
      const out = await prepareImage(readFileSync(photo));
      expect(Math.max(out.width, out.height)).toBeLessThanOrEqual(MAX_LONG_EDGE);
    }
  }, 120_000);

  test("refuses an image that declares more pixels than the limit", async () => {
    const huge = await sharp({ create: { width: 8000, height: 6000, channels: 3, background: "#ffffff" } }).png({ compressionLevel: 9 }).toBuffer();
    const err = await prepareImage(huge).catch((e) => e);
    expect(err.name).toBe("ImageRejectedError");
    const wrapped = await extractPageWithModel({ ...input, mimeType: "image/png", bytes: huge }, { client: fakeClient([]).client }).catch((e) => e);
    expect(wrapped).toMatchObject({ reason: "unreadable_input", retryable: false });
  });

  test("refuses bytes that are not an image", async () => {
    const err = await prepareImage(new Uint8Array([0xff, 0xd8, 0x00, 0x01, 0x02])).catch((e) => e);
    expect(err.name).toBe("ImageRejectedError");
  });

  test("converts PNG to JPEG without enlarging small images", async () => {
    const png = await sharp({ create: { width: 800, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const out = await prepareImage(png);
    expect([out.width, out.height, out.mediaType]).toEqual([800, 600, "image/jpeg"]);
  });
});

describe("PageExtractionWireSchema", () => {
  const countUnions = (node: unknown): number => {
    if (!node || typeof node !== "object") return 0;
    const n = node as Record<string, unknown>;
    const own = Array.isArray(n.type) || Array.isArray(n.anyOf) ? 1 : 0;
    return own + Object.values(n).reduce<number>((s, v) => s + (Array.isArray(v) ? v.reduce<number>((t, x) => t + countUnions(x), 0) : countUnions(v)), 0);
  };

  test("stays within the API's limit on union-typed properties", () => {
    expect(countUnions(zodOutputFormat(PageExtractionSchema).schema)).toBeGreaterThan(MAX_SCHEMA_UNIONS);
    expect(countUnions(zodOutputFormat(PageExtractionWireSchema).schema)).toBeLessThanOrEqual(MAX_SCHEMA_UNIONS);
  });

  test("empty strings on the wire normalize to null", () => {
    const wire = PageExtractionWireSchema.parse({
      ...cleanBill,
      hospital: "",
      procedure: "",
      room_type: "",
      notes: "",
      instructions_quote: "",
      line_items: cleanBill.line_items.map((l) => ({ ...l, box: { x: 0, y: 0, w: 0, h: 0 }, quote: "" })),
      sources: [],
    });
    expect(normalizeExtraction(wire)).toMatchObject({ hospital: null, procedure: null, room_type: null, notes: null, instructions_quote: null });
  });
});

describe("source regions", () => {
  test("a wire answer's boxes, quotes and field confidence survive normalization", async () => {
    const wire = {
      ...cleanBill,
      line_items: cleanBill.line_items.map((l, i) => ({ ...l, box: { x: 0.08, y: 0.4 + i * 0.03, w: 0.84, h: 0.025 }, quote: i ? "600.00" : "50,400.00" })),
      sources: [
        { field: "patient_name", x: 0.1, y: 0.12, w: 0.3, h: 0.02, quote: "Shri Naveen Iyer", confidence: 0.97 },
        { field: "diagnosis", x: 0.1, y: 0.2, w: 0.3, h: 0.02, quote: "Fever", confidence: 0.9 },
        { field: "printed_total", x: 1200, y: 900, w: 80, h: 20, quote: "Rs. 51,000/-", confidence: 0.8 },
      ],
    } as PageExtraction;
    const { client } = fakeClient([{ parsed: wire }]);
    const { extraction } = await extractPageWithModel(input, { client, effort: "medium", escalationEffort: null });
    expect(extraction.sources).toEqual([
      { field: "patient_name", x: 0.1, y: 0.12, w: 0.3, h: 0.02, quote: "Shri Naveen Iyer", confidence: 0.97 },
      // Pixel coordinates are not fractions: the quote is kept, the box is not.
      { field: "printed_total", x: 0, y: 0, w: 0, h: 0, quote: "Rs. 51,000/-", confidence: 0.8 },
    ]);
    expect(extraction.line_items[0]).toMatchObject({ box: { x: 0.08, y: 0.4, w: 0.84, h: 0.025 }, quote: "50,400.00" });
    expect(PageExtractionSchema.safeParse(extraction).success).toBe(true);
  });
});

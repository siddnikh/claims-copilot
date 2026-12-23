import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { ContentBlockParam } from "@anthropic-ai/sdk/resources/messages";
import { BoxSchema, FieldSourceSchema, PageExtractionSchema, type ClaimFacts, type PageExtraction } from "@/lib/types";
import type { Claim, Page } from "@/generated/prisma/client";
import { costUsd, getLlmClient, type Effort, type LlmClient, type TokenUsage } from "@/lib/llm";
import { ImageRejectedError, prepareImage } from "@/lib/extraction/image";
import { embeddedPageJpeg } from "@/lib/extraction/pdf-image";
import { normalizeExtraction } from "@/lib/extraction/normalize";
import { EXTRACTION_SYSTEM_PROMPT, EXTRACTION_USER_PROMPT } from "@/lib/extraction/prompt";
import { mergeExtractedPages, readExtractedPages } from "@/lib/extraction/merge";

export { mergeExtractedPages, readExtractedPages, findDuplicateBillPages } from "@/lib/extraction/merge";
export type { ExtractedPage, DuplicateBillPage } from "@/lib/extraction/merge";

export const EXTRACTION_MODEL = process.env.EXTRACTION_MODEL || "claude-opus-5-5";
// Medium by default: dense, skewed bill tables benefit from the model re-checking its line sum against the printed
// total. EXTRACTION_EFFORT=low-first reads every page at low and re-reads at EXTRACTION_ESCALATION_EFFORT (default
// medium) only the pages that fail the deterministic checks in escalationReasons. On a 9-page live sample it matched
// medium's accuracy but cost about 12% more, because medium thought little on those pages; re-measure on harder pages.
const EFFORT_ENV = process.env.EXTRACTION_EFFORT;
const LOW_FIRST = EFFORT_ENV === "low-first";
export const EXTRACTION_EFFORT: Effort = LOW_FIRST ? "low" : (EFFORT_ENV as Effort | undefined) || "medium";
const ESCALATION_ENV = process.env.EXTRACTION_ESCALATION_EFFORT;
export const EXTRACTION_ESCALATION_EFFORT: Effort | null =
  ESCALATION_ENV === "none" ? null : (ESCALATION_ENV as Effort | undefined) || (LOW_FIRST ? "medium" : null);
const EFFORT_RANK: Record<Effort, number> = { low: 0, medium: 1, high: 2 };
const MAX_TOKENS = 16_000;
const RETRY_MAX_TOKENS = 32_000;
export const ESCALATION_MIN_CONFIDENCE = 0.8;
const SUM_TOLERANCE_RUPEES = 1;
// Measured with count_tokens on a pack scan: about 2,985 input tokens as an image against 1,638 as a PDF document. The
// image is read at full scan resolution and its coordinates map back onto the page; set false to trade that for tokens.
const PDF_SCAN_AS_IMAGE = !/^(0|false|no)$/i.test(process.env.EXTRACTION_PDF_AS_IMAGE ?? "");

// The API rejects structured-output schemas with more than 16 nullable or union-typed properties, and the page schema
// has more. accident_history stays nullable because the prompt asks for null and it decides the waiting-period waiver.
// Free-text fields go on the wire as plain strings with "" for absent; normalizeExtraction maps "" to null,
// so the normalized result is unchanged. Every wire value is also a valid PageExtraction. Source boxes and quotes
// are required plain numbers and strings for the same reason (a zero-size box or "" means not located).
export const MAX_SCHEMA_UNIONS = 16;
const absentAsEmpty = z.string().describe('Empty string "" when not printed on this page.');
const LineItemSchema = PageExtractionSchema.shape.line_items.element;
export const PageExtractionWireSchema = PageExtractionSchema.extend({
  hospital: absentAsEmpty,
  procedure: absentAsEmpty,
  room_type: absentAsEmpty,
  notes: z.string().describe('Empty string "" when there is nothing to report.'),
  instructions_quote: absentAsEmpty,
  line_items: z.array(LineItemSchema.extend({ box: BoxSchema, quote: z.string() })),
  sources: z.array(FieldSourceSchema),
});

export type ExtractPageInput = {
  claimId: string;
  pageId: string;
  mimeType: string;
  // A single page: a one-page PDF or an image.
  bytes: Uint8Array;
};

export type LlmCallRecord = {
  claimId: string | null;
  // page.extract (first read), page.extract.retry (after max_tokens), page.extract.escalate (re-read at higher effort).
  step: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  // Not a database column: the LlmCall row folds cache writes into inputTokens. Kept here for cache-hit reporting.
  cacheWriteTokens: number;
  costUsd: number;
  latencyMs: number;
  ok: boolean;
  error: string | null;
};

export type ExtractDeps = {
  client?: LlmClient;
  // Null disables logging (offline scripts). Defaults to an LlmCall row in the database.
  logCall?: ((call: LlmCallRecord) => Promise<void>) | null;
  model?: string;
  // First-read effort, and the effort a page is re-read at when it fails the checks (null disables re-reading).
  effort?: Effort;
  escalationEffort?: Effort | null;
};

export class ExtractionError extends Error {
  calls: LlmCallRecord[] = [];
  constructor(
    message: string,
    readonly reason: "refusal" | "max_tokens" | "invalid_output" | "api_error" | "unreadable_input",
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ExtractionError";
  }
}

async function logToDb(call: LlmCallRecord) {
  const { db } = await import("@/lib/db");
  const { cacheWriteTokens, ...row } = call;
  void cacheWriteTokens;
  await db.llmCall.create({ data: row });
}

export async function buildPageContent(input: Pick<ExtractPageInput, "mimeType" | "bytes">): Promise<ContentBlockParam[]> {
  let source: ContentBlockParam;
  // A scanned PDF page that is only a JPEG goes as an image: predictable visual tokens, no PDF processing overhead,
  // and coordinates that map back onto the scan.
  const scan = input.mimeType === "application/pdf" && PDF_SCAN_AS_IMAGE ? await embeddedPageJpeg(input.bytes) : null;
  if (input.mimeType === "application/pdf" && !scan) {
    source = {
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: Buffer.from(input.bytes).toString("base64") },
    };
  } else {
    const image = await prepareImage(scan ?? input.bytes);
    source = { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.bytes.toString("base64") } };
  }
  return [source, { type: "text", text: EXTRACTION_USER_PROMPT }];
}

const describeError = (err: unknown) => {
  if (err instanceof Anthropic.RateLimitError) return `rate_limited: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return `connection: ${err.message}`;
  if (err instanceof Anthropic.APIError) return `api_${err.status ?? "error"}: ${err.message}`;
  return String(err);
};

export type ExtractResult = {
  extraction: PageExtraction;
  calls: LlmCallRecord[];
  // Why the first read was re-read at higher effort; empty when it was not.
  escalation: string[];
};

const REQUIRED_FIELDS: Partial<Record<PageExtraction["doc_type"], (keyof PageExtraction)[]>> = {
  bill: ["patient_name", "printed_total"],
  discharge: ["patient_name", "admission_date", "discharge_date", "diagnosis"],
};

// Deterministic checks on a normalized read that justify a second, more careful read.
export function escalationReasons(e: PageExtraction): string[] {
  const reasons: string[] = [];
  if (e.confidence < ESCALATION_MIN_CONFIDENCE) reasons.push("low_confidence");
  const missing = (REQUIRED_FIELDS[e.doc_type] ?? []).filter((f) => e[f] === null);
  if (missing.length) reasons.push(`missing:${missing.join(",")}`);
  if (e.doc_type === "bill") {
    if (!e.line_items.length) reasons.push("no_line_items");
    else if (e.printed_total !== null) {
      const sum = e.line_items.reduce((s, l) => s + (l.amount ?? 0), 0);
      if (Math.abs(sum - e.printed_total) > SUM_TOLERANCE_RUPEES) reasons.push("line_sum_mismatch");
    }
  }
  return reasons;
}

// The model path without persistence: returns the normalized extraction and one record per API call made.
export async function extractPageWithModel(input: ExtractPageInput, deps: Omit<ExtractDeps, "logCall"> = {}): Promise<ExtractResult> {
  const client = deps.client ?? getLlmClient();
  const model = deps.model ?? EXTRACTION_MODEL;
  const content = await buildPageContent(input).catch((err) => {
    if (err instanceof ImageRejectedError) throw new ExtractionError(`page ${input.pageId}: ${err.message}`, "unreadable_input", false);
    throw err;
  });
  const calls: LlmCallRecord[] = [];

  const attempt = async (step: string, maxTokens: number, effort: Effort) => {
    const started = Date.now();
    const record = (usage: TokenUsage | null, ok: boolean, error: string | null) => {
      const u = usage ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      calls.push({
        claimId: input.claimId,
        step,
        model,
        // LlmCall has no cache-write column, so cache writes are counted as input tokens (cost uses the write price).
        inputTokens: u.inputTokens + u.cacheWriteTokens,
        outputTokens: u.outputTokens,
        cacheReadTokens: u.cacheReadTokens,
        cacheWriteTokens: u.cacheWriteTokens,
        costUsd: costUsd(model, u),
        latencyMs: Date.now() - started,
        ok,
        error,
      });
    };
    try {
      const response = await client.parseStructured({
        model,
        system: EXTRACTION_SYSTEM_PROMPT,
        content,
        schema: PageExtractionWireSchema as z.ZodType<PageExtraction>,
        effort,
        maxTokens,
      });
      if (response.stopReason === "refusal") {
        record(response.usage, false, "refusal");
        throw new ExtractionError(`model refused page ${input.pageId}`, "refusal", false);
      }
      if (response.stopReason === "max_tokens") {
        record(response.usage, false, "max_tokens");
        return null;
      }
      const parsed = response.parsed ? { success: true as const, data: response.parsed } : fallbackParse(response.rawText);
      if (!parsed.success) {
        record(response.usage, false, `invalid_output (${response.stopReason}): ${parsed.error}`.slice(0, 500));
        throw new ExtractionError(`invalid model output for page ${input.pageId}: ${parsed.error}`, "invalid_output", true);
      }
      record(response.usage, true, null);
      return parsed.data;
    } catch (err) {
      if (err instanceof ExtractionError) throw err;
      record(null, false, describeError(err).slice(0, 500));
      throw new ExtractionError(describeError(err), "api_error", true);
    }
  };

  const effort = deps.effort ?? EXTRACTION_EFFORT;
  const escalateTo = deps.escalationEffort === undefined ? EXTRACTION_ESCALATION_EFFORT : deps.escalationEffort;
  try {
    // A truncated answer usually means thinking ran long on a dense page: retry once with more room and low effort.
    const raw = (await attempt("page.extract", MAX_TOKENS, effort)) ?? (await attempt("page.extract.retry", RETRY_MAX_TOKENS, "low"));
    if (!raw) throw new ExtractionError(`output truncated twice for page ${input.pageId}`, "max_tokens", false);
    const first = normalizeExtraction(raw);
    const escalation = escalateTo && EFFORT_RANK[escalateTo] > EFFORT_RANK[effort] ? escalationReasons(first) : [];
    if (!escalation.length) return { extraction: first, calls, escalation };
    // The first read is a usable answer, so a failed re-read (API error, truncation, bad JSON) falls back to it.
    // A refusal on the re-read still propagates.
    const second = await attempt("page.extract.escalate", MAX_TOKENS, escalateTo!).catch((err) => {
      if (err instanceof ExtractionError && err.reason === "refusal") throw err;
      return null;
    });
    return { extraction: second ? normalizeExtraction(second) : first, calls, escalation };
  } catch (err) {
    if (err instanceof ExtractionError) err.calls = calls;
    throw err;
  }
}

function fallbackParse(rawText: string | null): { success: true; data: PageExtraction } | { success: false; error: string } {
  if (rawText === null) return { success: false, error: "no text in response" };
  try {
    const result = PageExtractionSchema.safeParse(JSON.parse(rawText));
    return result.success ? { success: true, data: result.data } : { success: false, error: result.error.message };
  } catch (err) {
    return { success: false, error: `not JSON: ${String(err)}` };
  }
}

// Classifies one page and extracts its structured fields with the vision model.
export async function extractPage(input: ExtractPageInput, deps: ExtractDeps = {}): Promise<PageExtraction> {
  const logCall = deps.logCall === undefined ? logToDb : deps.logCall;
  const log = async (calls: LlmCallRecord[]) => {
    if (!logCall) return;
    for (const call of calls) {
      try {
        await logCall(call);
      } catch (err) {
        // Prisma validation errors echo the argument values, so only the error's name and code are logged.
        const code = (err as { code?: unknown }).code;
        console.error(`failed to record LlmCall for claim ${call.claimId}: ${err instanceof Error ? err.name : "unknown"}${code ? ` ${String(code)}` : ""}`);
      }
    }
  };
  try {
    const result = await extractPageWithModel(input, deps);
    await log(result.calls);
    return result.extraction;
  } catch (err) {
    if (err instanceof ExtractionError) await log(err.calls);
    throw err;
  }
}

// Merges per-page extractions into one claim-level view, choosing a source page for each field.
export function mergeFacts(claim: Claim, pages: Page[]): Omit<ClaimFacts, "member"> {
  return mergeExtractedPages(claim, readExtractedPages(pages));
}

import Anthropic from "@anthropic-ai/sdk";
import type { ContentBlockParam } from "@anthropic-ai/sdk/resources/messages";
import { PageExtractionSchema, type ClaimFacts, type PageExtraction } from "@/lib/types";
import type { Claim, Page } from "@/generated/prisma/client";
import { costUsd, getLlmClient, type Effort, type LlmClient, type TokenUsage } from "@/lib/llm";
import { prepareImage } from "@/lib/extraction/image";
import { normalizeExtraction } from "@/lib/extraction/normalize";
import { EXTRACTION_SYSTEM_PROMPT, EXTRACTION_USER_PROMPT } from "@/lib/extraction/prompt";
import { mergeExtractedPages, readExtractedPages } from "@/lib/extraction/merge";

export { mergeExtractedPages, readExtractedPages, findDuplicateBillPages } from "@/lib/extraction/merge";
export type { ExtractedPage, DuplicateBillPage } from "@/lib/extraction/merge";

export const EXTRACTION_MODEL = process.env.EXTRACTION_MODEL || "claude-opus-5-5";
// Medium: dense, skewed bill tables benefit from the model re-checking its line sum against the printed total,
// which low effort tends to skip; high costs more output tokens per page for little gain on one-page documents.
export const EXTRACTION_EFFORT = (process.env.EXTRACTION_EFFORT as Effort | undefined) || "medium";
const MAX_TOKENS = 16_000;
const RETRY_MAX_TOKENS = 32_000;

export type ExtractPageInput = {
  claimId: string;
  pageId: string;
  mimeType: string;
  // A single page: a one-page PDF or an image.
  bytes: Uint8Array;
};

export type LlmCallRecord = {
  claimId: string | null;
  step: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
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
  effort?: Effort;
};

export class ExtractionError extends Error {
  calls: LlmCallRecord[] = [];
  constructor(
    message: string,
    readonly reason: "refusal" | "max_tokens" | "invalid_output" | "api_error",
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "ExtractionError";
  }
}

async function logToDb(call: LlmCallRecord) {
  const { db } = await import("@/lib/db");
  await db.llmCall.create({ data: call });
}

export async function buildPageContent(input: Pick<ExtractPageInput, "mimeType" | "bytes">): Promise<ContentBlockParam[]> {
  let source: ContentBlockParam;
  if (input.mimeType === "application/pdf") {
    source = {
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: Buffer.from(input.bytes).toString("base64") },
    };
  } else {
    const image = await prepareImage(input.bytes);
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

export type ExtractResult = { extraction: PageExtraction; calls: LlmCallRecord[] };

// The model path without persistence: returns the normalized extraction and one record per API call made.
export async function extractPageWithModel(input: ExtractPageInput, deps: Omit<ExtractDeps, "logCall"> = {}): Promise<ExtractResult> {
  const client = deps.client ?? getLlmClient();
  const model = deps.model ?? EXTRACTION_MODEL;
  const content = await buildPageContent(input);
  const calls: LlmCallRecord[] = [];

  const attempt = async (maxTokens: number, effort: Effort) => {
    const started = Date.now();
    const record = (usage: TokenUsage | null, ok: boolean, error: string | null) => {
      const u = usage ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      calls.push({
        claimId: input.claimId,
        step: "page.extract",
        model,
        // LlmCall has no cache-write column, so cache writes are counted as input tokens (cost uses the write price).
        inputTokens: u.inputTokens + u.cacheWriteTokens,
        outputTokens: u.outputTokens,
        cacheReadTokens: u.cacheReadTokens,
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
        schema: PageExtractionSchema,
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
  try {
    // A truncated answer usually means thinking ran long on a dense page: retry once with more room and less effort.
    const raw = (await attempt(MAX_TOKENS, effort)) ?? (await attempt(RETRY_MAX_TOKENS, "low"));
    if (!raw) throw new ExtractionError(`output truncated twice for page ${input.pageId}`, "max_tokens", false);
    return { extraction: normalizeExtraction(raw), calls };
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
        console.error("failed to record LlmCall", err);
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

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { ContentBlockParam } from "@anthropic-ai/sdk/resources/messages";
import type { z } from "zod";

export type Effort = "low" | "medium" | "high";

export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type StructuredRequest<T> = {
  model: string;
  system: string;
  content: ContentBlockParam[];
  schema: z.ZodType<T>;
  effort: Effort;
  maxTokens: number;
};

export type StructuredResponse<T> = {
  parsed: T | null;
  rawText: string | null;
  stopReason: string | null;
  usage: TokenUsage;
};

// The only surface extraction depends on, so tests and offline scripts can inject a fake.
export interface LlmClient {
  parseStructured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>>;
}

// USD per million tokens.
export const PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  // cacheWrite is the 5-minute cache write price.
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

export function costUsd(model: string, usage: TokenUsage): number {
  const p = PRICING[model] ?? PRICING["claude-opus-5-5"];
  return (
    (usage.inputTokens * p.input +
      usage.outputTokens * p.output +
      usage.cacheReadTokens * p.cacheRead +
      usage.cacheWriteTokens * p.cacheWrite) /
    1_000_000
  );
}

// The SDK timeout bounds each attempt only until response headers arrive; on a stream the body can run on, so a
// total deadline per call (SDK retries included) is enforced with an abort signal. Two calls per page (a low read and
// a medium re-read) must fit a 300 s serverless function.
export const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS) || 60_000;
export const LLM_DEADLINE_MS = Number(process.env.LLM_DEADLINE_MS) || 140_000;
export const LLM_MAX_RETRIES = process.env.LLM_MAX_RETRIES === undefined ? 1 : Number(process.env.LLM_MAX_RETRIES);

export type InferenceResidency = {
  // "gateway": requests go to ANTHROPIC_BASE_URL (for example an India-hosted gateway); "direct": to api.anthropic.com.
  mode: "direct" | "gateway";
  host: string;
  offshoreAllowed: boolean;
};

export function inferenceResidency(env: Record<string, string | undefined> = process.env): InferenceResidency {
  const baseUrl = env.ANTHROPIC_BASE_URL?.trim();
  return {
    mode: baseUrl ? "gateway" : "direct",
    host: baseUrl ? safeHost(baseUrl) : "api.anthropic.com",
    offshoreAllowed: !/^(0|false|no)$/i.test(env.ALLOW_OFFSHORE_INFERENCE?.trim() ?? ""),
  };
}

const safeHost = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-url";
  }
};

export class OffshoreInferenceBlockedError extends Error {
  constructor() {
    super("ALLOW_OFFSHORE_INFERENCE=false and ANTHROPIC_BASE_URL is unset: refusing to send documents to api.anthropic.com");
    this.name = "OffshoreInferenceBlockedError";
  }
}

export class AnthropicLlmClient implements LlmClient {
  constructor(private readonly client: Anthropic) {}

  async parseStructured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    // Streaming lifts the SDK's 10-minute non-streaming guard, which rejects large max_tokens before sending.
    // The format is sent without its parse hook: the SDK would throw on truncated or off-schema JSON, and the
    // caller needs the stop reason and raw text to tell max_tokens from invalid output.
    const { type, schema } = zodOutputFormat(req.schema);
    const response = await this.client.messages
      .stream({
        model: req.model,
        max_tokens: req.maxTokens,
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        messages: [{ role: "user", content: req.content }],
        output_config: { format: { type, schema }, effort: req.effort },
      }, { signal: AbortSignal.timeout(LLM_DEADLINE_MS) })
      .finalMessage();
    const text = response.content.find((b) => b.type === "text");
    const rawText = text && text.type === "text" ? text.text : null;
    return {
      parsed: response.stop_reason === "max_tokens" ? null : parseJson(req.schema, rawText),
      rawText,
      stopReason: response.stop_reason,
      usage: {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }
}

function parseJson<T>(schema: z.ZodType<T>, rawText: string | null): T | null {
  if (rawText === null) return null;
  try {
    const result = schema.safeParse(JSON.parse(rawText));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

let override: LlmClient | null = null;
let shared: LlmClient | null = null;

export function getLlmClient(): LlmClient {
  if (override) return override;
  const residency = inferenceResidency();
  if (residency.mode === "direct" && !residency.offshoreAllowed) throw new OffshoreInferenceBlockedError();
  if (!shared) {
    console.info(`[llm] inference residency: ${residency.mode} via ${residency.host}`);
    shared = new AnthropicLlmClient(
      new Anthropic({
        baseURL: process.env.ANTHROPIC_BASE_URL?.trim() || undefined,
        maxRetries: LLM_MAX_RETRIES,
        timeout: LLM_TIMEOUT_MS,
      }),
    );
  }
  return shared;
}

export function setLlmClient(client: LlmClient | null) {
  override = client;
}

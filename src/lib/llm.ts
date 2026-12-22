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

class AnthropicLlmClient implements LlmClient {
  constructor(private readonly client: Anthropic) {}

  async parseStructured<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>> {
    const response = await this.client.messages.parse({
      model: req.model,
      max_tokens: req.maxTokens,
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: req.content }],
      output_config: { format: zodOutputFormat(req.schema), effort: req.effort },
    });
    const text = response.content.find((b) => b.type === "text");
    return {
      parsed: (response.parsed_output ?? null) as T | null,
      rawText: text && text.type === "text" ? text.text : null,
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

let override: LlmClient | null = null;
let shared: LlmClient | null = null;

export function getLlmClient(): LlmClient {
  if (override) return override;
  shared ??= new AnthropicLlmClient(new Anthropic());
  return shared;
}

export function setLlmClient(client: LlmClient | null) {
  override = client;
}

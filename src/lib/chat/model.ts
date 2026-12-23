import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageParam, TextBlockParam } from "@anthropic-ai/sdk/resources/messages";
import { inferenceResidency, LLM_MAX_RETRIES, LLM_TIMEOUT_MS, OffshoreInferenceBlockedError, type Effort, type TokenUsage } from "@/lib/llm";

export const CHAT_MODEL = "claude-opus-5-5";
export const CHAT_DEADLINE_MS = Number(process.env.CHAT_DEADLINE_MS) || 90_000;

export type ChatRequest = { system: TextBlockParam[]; messages: MessageParam[]; maxTokens: number; effort: Effort };
export type ChatStreamResult = { text: string; usage: TokenUsage; stopReason: string | null };

// The only surface the chat depends on, so tests can inject a scripted model.
export interface ChatModel {
  readonly model: string;
  stream(req: ChatRequest, onText: (delta: string) => void, signal?: AbortSignal): Promise<ChatStreamResult>;
}

class AnthropicChatModel implements ChatModel {
  readonly model = CHAT_MODEL;
  constructor(private readonly client: Anthropic) {}

  async stream(req: ChatRequest, onText: (delta: string) => void, signal?: AbortSignal): Promise<ChatStreamResult> {
    const deadline = AbortSignal.timeout(CHAT_DEADLINE_MS);
    const stream = this.client.messages.stream(
      { model: this.model, max_tokens: req.maxTokens, system: req.system, messages: req.messages, output_config: { effort: req.effort } },
      { signal: signal ? AbortSignal.any([signal, deadline]) : deadline },
    );
    stream.on("text", onText);
    const message = await stream.finalMessage();
    const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    return {
      text,
      stopReason: message.stop_reason,
      usage: {
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }
}

let override: ChatModel | null = null;
let shared: ChatModel | null = null;

// Same residency rule as document reading: claim text never goes offshore when that is switched off.
export function getChatModel(): ChatModel {
  if (override) return override;
  const residency = inferenceResidency();
  if (residency.mode === "direct" && !residency.offshoreAllowed) throw new OffshoreInferenceBlockedError();
  shared ??= new AnthropicChatModel(
    new Anthropic({ baseURL: process.env.ANTHROPIC_BASE_URL?.trim() || undefined, maxRetries: LLM_MAX_RETRIES, timeout: LLM_TIMEOUT_MS }),
  );
  return shared;
}

export function setChatModel(model: ChatModel | null) {
  override = model;
}

import { afterEach, describe, expect, test } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { AnthropicLlmClient, getLlmClient, inferenceResidency, OffshoreInferenceBlockedError } from "@/lib/llm";

const Schema = z.object({ answer: z.number() });

// A Messages API stream as server-sent events: message_start, one text block, message_delta with the stop reason.
function sse(text: string, stopReason: string) {
  const events: [string, unknown][] = [
    ["message_start", { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 120, output_tokens: 1, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 } } }],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 42 } }],
    ["message_stop", { type: "message_stop" }],
  ];
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

function clientReturning(text: string, stopReason: string) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(sse(text, stopReason), { headers: { "content-type": "text/event-stream" } });
  };
  const anthropic = new Anthropic({ apiKey: "test", fetch: fetch as typeof globalThis.fetch, maxRetries: 0 });
  return { llm: new AnthropicLlmClient(anthropic), bodies };
}

const req = (maxTokens: number) => ({ model: "claude-opus-5-5", system: "s", content: [{ type: "text" as const, text: "q" }], schema: Schema, effort: "low" as const, maxTokens });

describe("AnthropicLlmClient", () => {
  test("streams a 32k-token request (the SDK refuses that without streaming) and parses the JSON", async () => {
    const { llm, bodies } = clientReturning('{"answer":4}', "end_turn");
    const out = await llm.parseStructured(req(32_000));
    expect(out).toMatchObject({ parsed: { answer: 4 }, stopReason: "end_turn", usage: { inputTokens: 120, outputTokens: 42, cacheReadTokens: 2000 } });
    expect(bodies[0]).toMatchObject({ stream: true, max_tokens: 32_000, output_config: { effort: "low", format: { type: "json_schema" } } });
  });

  test("truncated JSON comes back as max_tokens instead of throwing", async () => {
    const { llm } = clientReturning('{"answ', "max_tokens");
    expect(await llm.parseStructured(req(16_000))).toMatchObject({ parsed: null, rawText: '{"answ', stopReason: "max_tokens" });
  });

  test("off-schema JSON leaves parsed null and keeps the raw text for the caller's error", async () => {
    const { llm } = clientReturning('{"answer":"four"}', "end_turn");
    expect(await llm.parseStructured(req(16_000))).toMatchObject({ parsed: null, rawText: '{"answer":"four"}' });
  });
});

describe("inference residency", () => {
  const saved = { ALLOW_OFFSHORE_INFERENCE: process.env.ALLOW_OFFSHORE_INFERENCE, ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  test("defaults to direct and allowed", () => {
    expect(inferenceResidency({})).toEqual({ mode: "direct", host: "api.anthropic.com", offshoreAllowed: true });
  });

  test("ANTHROPIC_BASE_URL selects a gateway and reports only its host", () => {
    expect(inferenceResidency({ ANTHROPIC_BASE_URL: "https://llm.example.in/anthropic?key=secret" })).toMatchObject({ mode: "gateway", host: "llm.example.in" });
  });

  test("ALLOW_OFFSHORE_INFERENCE=false blocks the direct client but not a gateway", () => {
    process.env.ALLOW_OFFSHORE_INFERENCE = "false";
    delete process.env.ANTHROPIC_BASE_URL;
    expect(() => getLlmClient()).toThrow(OffshoreInferenceBlockedError);
    process.env.ANTHROPIC_BASE_URL = "https://llm.example.in";
    expect(() => getLlmClient()).not.toThrow();
  });
});

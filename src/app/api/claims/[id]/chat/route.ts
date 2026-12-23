import { actorFor, authorize } from "@/lib/auth/dal";
import { fail, readJson } from "@/lib/http";
import { OffshoreInferenceBlockedError } from "@/lib/llm";
import { loadChatContext } from "@/lib/chat/context";
import { getChatModel } from "@/lib/chat/model";
import { ChatRequestSchema, chatRateLimited, runChat, type ChatEvent } from "@/lib/chat/run";

export const maxDuration = 120;

// Streams newline-delimited JSON events: "delta" (text cleared by the citation gate), then one "final" or "error".
export async function POST(request: Request, ctx: RouteContext<"/api/claims/[id]/chat">) {
  const auth = await authorize(request, { capability: "claims.view" });
  if (auth.response) return auth.response;
  const { id } = await ctx.params;
  const body = await readJson(request, ChatRequestSchema);
  if (body.response) return body.response;

  const actor = actorFor(auth.user);
  if (await chatRateLimited(actor)) return fail(429, "Too many questions in the last 10 minutes. Wait a few minutes and ask again.");

  const context = await loadChatContext(id);
  if (!context) return fail(404, "Claim not found.");

  let model;
  try {
    model = getChatModel();
  } catch (e) {
    if (e instanceof OffshoreInferenceBlockedError) return fail(503, "Ask is switched off: claim data may not leave India and no India-hosted model is configured.");
    throw e;
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: ChatEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        } catch {
          // The officer closed the panel; the call is still logged below.
        }
      };
      try {
        await runChat({ ctx: context, body: body.data, model, actor, emit, signal: request.signal });
      } finally {
        try {
          controller.close();
        } catch {}
      }
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
  });
}

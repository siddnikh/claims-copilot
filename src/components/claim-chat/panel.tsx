"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangleIcon, InfoIcon, Loader2Icon, SearchXIcon, SendIcon, SquareIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { askClaim } from "@/api/chat";
import { REFUSAL_TEXT } from "@/lib/chat/citations";
import type { ChatSources } from "@/lib/chat/run";
import { cn } from "@/lib/utils";
import { CitedAnswer } from "./citation-chips";

export const SUGGESTED_QUESTIONS = [
  "Why was the room rent cut?",
  "What does the discharge summary say about the cause of admission?",
  "Is anything on page 6 hard to read?",
];

type Turn =
  | { role: "user"; text: string }
  | { role: "assistant"; state: "streaming"; draft: string }
  | { role: "assistant"; state: "answered"; text: string; sources: ChatSources }
  | { role: "assistant"; state: "refused" }
  | { role: "assistant"; state: "error"; message: string; question: string };

type HistoryItem = { role: "user" | "assistant"; content: string };

const historyOf = (turns: Turn[]): HistoryItem[] =>
  turns.flatMap((t): HistoryItem[] => {
    if (t.role === "user") return [{ role: "user", content: t.text }];
    if (t.state === "answered") return [{ role: "assistant", content: t.text }];
    if (t.state === "refused") return [{ role: "assistant", content: REFUSAL_TEXT }];
    return [];
  });

export type ClaimChatPanelProps = {
  claimId: string;
  // When the claim view handles page selection itself; otherwise page chips link to ?tab=chat&page=<id>.
  onOpenPage?: (pageId: string) => void;
  className?: string;
};

// Officer chat grounded on one claim. Session-only: nothing is stored client-side, every question is audited.
export function ClaimChatPanel({ claimId, onOpenPage, className }: ClaimChatPanelProps) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const busy = turns.at(-1)?.role === "assistant" && (turns.at(-1) as { state: string }).state === "streaming";

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [turns]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const setLast = (t: Turn) => setTurns((prev) => [...prev.slice(0, -1), t]);

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    const history = historyOf(turns);
    setTurns((prev) => [...prev, { role: "user", text: q }, { role: "assistant", state: "streaming", draft: "" }]);
    setInput("");
    const controller = new AbortController();
    abortRef.current = controller;
    let draft = "";
    let settled = false;
    try {
      await askClaim(
        claimId,
        { question: q, history },
        (e) => {
          if (e.type === "delta") {
            draft += e.text;
            setLast({ role: "assistant", state: "streaming", draft });
          } else if (e.type === "final") {
            settled = true;
            setLast(e.refused ? { role: "assistant", state: "refused" } : { role: "assistant", state: "answered", text: e.answer, sources: e.sources });
          } else {
            settled = true;
            setLast({ role: "assistant", state: "error", message: e.message, question: q });
          }
        },
        controller.signal,
      );
      if (!settled) setLast({ role: "assistant", state: "error", message: "The answer was cut off before it finished. Ask again.", question: q });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        setLast({ role: "assistant", state: "error", message: "Stopped. Nothing was saved to the claim.", question: q });
      } else {
        setLast({ role: "assistant", state: "error", message: e instanceof Error ? e.message : "Something went wrong.", question: q });
      }
    } finally {
      abortRef.current = null;
    }
  }

  return (
    <section aria-label="Ask about this claim" className={cn("flex min-h-0 flex-col gap-3", className)}>
      <Alert>
        <InfoIcon aria-hidden />
        <AlertDescription>Answers help you read the file. They do not change the payable or the decision.</AlertDescription>
      </Alert>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto" aria-live="polite">
        {turns.length === 0 && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">Ask about this claim&apos;s documents, bill lines, adjudication or policy wording. Every answer cites its page or clause.</p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTED_QUESTIONS.map((s) => (
                <Button key={s} variant="outline" size="sm" className="h-auto max-w-full shrink justify-start py-1 text-left whitespace-normal" onClick={() => ask(s)}>
                  {s}
                </Button>
              ))}
            </div>
          </div>
        )}
        {turns.map((t, i) =>
          t.role === "user" ? (
            <p key={i} className="max-w-[85%] self-end rounded-lg bg-muted px-3 py-2 text-sm">
              {t.text}
            </p>
          ) : (
            <div key={i} className="max-w-full text-sm">
              {t.state === "streaming" &&
                (t.draft ? (
                  <div className="flex flex-col gap-1 text-muted-foreground">
                    <CitedAnswer text={t.draft} claimId={claimId} sources={null} />
                    <span className="inline-flex items-center gap-1 text-xs">
                      <Loader2Icon className="size-3 animate-spin motion-reduce:animate-none" aria-hidden />
                      Checking every source is in this claim…
                    </span>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-2 text-muted-foreground">
                    <Loader2Icon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
                    Reading this claim&apos;s documents…
                  </span>
                ))}
              {t.state === "answered" && <CitedAnswer text={t.text} claimId={claimId} sources={t.sources} onOpenPage={onOpenPage} />}
              {t.state === "refused" && (
                <p className="inline-flex items-center gap-2 text-muted-foreground">
                  <SearchXIcon className="size-4" aria-hidden />
                  {REFUSAL_TEXT}
                </p>
              )}
              {t.state === "error" && (
                <div className="flex flex-wrap items-center gap-2 text-destructive">
                  <AlertTriangleIcon className="size-4" aria-hidden />
                  <span>{t.message}</span>
                  <Button variant="outline" size="sm" className="h-7" disabled={busy} onClick={() => ask(t.question)}>
                    Ask again
                  </Button>
                </div>
              )}
            </div>
          ),
        )}
        <div ref={endRef} />
      </div>

      <form
        className="flex flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
      >
        <label htmlFor={`claim-chat-${claimId}`} className="sr-only">
          Question about this claim
        </label>
        <Textarea
          id={`claim-chat-${claimId}`}
          value={input}
          maxLength={1000}
          placeholder="Ask about this claim…"
          className="max-h-40 min-h-12 resize-none"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void ask(input);
            }
          }}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">Enter to send, Shift+Enter for a new line. Each question is recorded in the audit log.</span>
          {busy ? (
            <Button type="button" size="sm" variant="outline" onClick={() => abortRef.current?.abort()}>
              <SquareIcon aria-hidden />
              Stop
            </Button>
          ) : (
            <Button type="submit" size="sm" disabled={!input.trim()}>
              <SendIcon aria-hidden />
              Ask
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}

export default ClaimChatPanel;

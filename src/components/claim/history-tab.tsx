"use client";

import { useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { DecisionBadge } from "@/components/app/decision-badge";
import { TONE_CLASS } from "@/components/app/tone";
import { useClaimView } from "@/components/claim/claim-context";
import { Amount } from "@/components/claim/sourced";
import { formatDate, formatDateTime, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ViewEvent, ViewSubmission } from "@/components/claim/types";

function submissionState(s: ViewSubmission): { label: string; tone: keyof typeof TONE_CLASS } {
  if (s.status === "failed") return { label: "Refused by core", tone: "destructive" };
  if (s.status === "pending") return { label: s.attempts > 1 ? `Core busy, retrying (attempt ${s.attempts})` : "Sending", tone: "warning-outline" };
  if (s.reconciledAt) return s.mismatch ? { label: "Core mismatch", tone: "destructive" } : { label: "Confirmed by core, status checked", tone: "success" };
  return { label: "Confirmed by core, status check pending", tone: "success" };
}

// Every decision ever sent to the core, oldest first. A pushed decision is not final: a reopened and changed
// decision goes as an amendment with its own RequestId.
export function CoreSubmissions() {
  const { data } = useClaimView();
  if (!data.submissions.length) return <p className="text-sm text-muted-foreground">Nothing has been sent to the core system yet.</p>;
  const latestId = data.submissions.at(-1)?.id;
  return (
    <ol className="flex flex-col gap-2">
      {data.submissions.map((s, i) => {
        const state = submissionState(s);
        return (
          <li key={s.id} className={cn("flex flex-col gap-1 rounded-md border p-2 text-sm", s.id !== latestId && "opacity-75")}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">{i === 0 ? "First submission" : `Amendment ${i}`}</span>
              <DecisionBadge decision={s.decision} />
              <Amount paise={s.payablePaise} className="font-medium" />
              <Badge variant="outline" className={TONE_CLASS[state.tone]}>
                {state.label}
              </Badge>
              {s.id !== latestId && <span className="text-xs text-muted-foreground">superseded</span>}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
              {s.referenceNumber && <span>Core ref {s.referenceNumber}</span>}
              {s.submittedAt && <span>Sent {formatDateTime(s.submittedAt)}</span>}
              {s.reconciledAt && (
                <span>
                  Core reports {s.coreStatus ?? "?"}, {s.corePayablePaise != null ? <Amount paise={s.corePayablePaise} /> : "no amount"} at {formatTime(s.reconciledAt)}
                </span>
              )}
              <span className="font-mono">{s.requestId}</span>
            </div>
            {s.lastError && <p className="text-xs text-destructive">{s.lastError.split("\n")[0]}</p>}
          </li>
        );
      })}
    </ol>
  );
}

type Filter = "all" | "officer" | "system" | "core";

function EventRow({ e }: { e: ViewEvent }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="flex flex-col gap-1 border-l pl-3">
      <div className="flex items-start gap-2 text-sm">
        <span className="w-11 shrink-0 text-xs text-muted-foreground tabular-nums">{formatTime(e.at)}</span>
        <div className="flex min-w-0 flex-col">
          <span>{e.sentence}</span>
          <span className="text-xs text-muted-foreground">{e.actor}</span>
        </div>
        {e.details.length > 0 && (
          <button
            type="button"
            className="ml-auto inline-flex shrink-0 items-center text-xs text-muted-foreground hover:text-foreground"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            Details
            <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform motion-reduce:transition-none", open && "rotate-90")} />
          </button>
        )}
      </div>
      {open && (
        <dl className="ml-13 grid grid-cols-[auto_1fr] gap-x-3 rounded bg-muted/50 p-2 text-xs">
          {e.details.map((d) => (
            <div key={d.key} className="contents">
              <dt className="text-muted-foreground">{d.key}</dt>
              <dd className="font-mono break-all">{d.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

export function HistoryTab() {
  const { data } = useClaimView();
  const [filter, setFilter] = useState<Filter>("all");
  const events = data.timeline.filter((e) => filter === "all" || e.group === filter);
  const days: { day: string; events: ViewEvent[] }[] = [];
  for (const e of events) {
    const day = formatDate(e.at);
    const last = days.at(-1);
    if (last && last.day === day) last.events.push(e);
    else days.push({ day, events: [e] });
  }
  return (
    <div className="flex flex-col gap-5">
      <section aria-labelledby="core-title" className="flex flex-col gap-2">
        <h3 id="core-title" className="text-sm font-medium">
          Sent to the core system
        </h3>
        <CoreSubmissions />
      </section>
      <section aria-labelledby="timeline-title" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="timeline-title" className="text-sm font-medium">
            Timeline
          </h3>
          <ToggleGroup value={[filter]} onValueChange={(v) => setFilter((v[0] as Filter) ?? "all")} size="sm" variant="outline" className="ml-auto" aria-label="Filter timeline">
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="officer">Officer actions</ToggleGroupItem>
            <ToggleGroupItem value="system">System</ToggleGroupItem>
            <ToggleGroupItem value="core">Core</ToggleGroupItem>
          </ToggleGroup>
        </div>
        {days.map((d) => (
          <div key={d.day} className="flex flex-col gap-2">
            <h4 className="text-xs font-medium text-muted-foreground">{d.day}</h4>
            <ol className="flex flex-col gap-2">
              {d.events.map((e) => (
                <EventRow key={e.id} e={e} />
              ))}
            </ol>
          </div>
        ))}
        {!days.length && <p className="text-sm text-muted-foreground">No events in this filter.</p>}
      </section>
    </div>
  );
}

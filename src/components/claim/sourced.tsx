"use client";

import type { ReactNode } from "react";
import { FileTextIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { useClaimView, type Highlight } from "@/components/claim/claim-context";
import { docLabel } from "@/lib/claims/provenance";
import { formatDate, formatInr, formatInrDelta } from "@/lib/format";
import { cn } from "@/lib/utils";

// The only components in src/components/claim that format money or render a fact (UX spec 3.7). Every value
// carries its source; one without a source says so instead of looking authoritative.

export type Source =
  | { pageId: string; highlight?: Highlight }
  | { lines: number[]; label: string }
  | { clause: string }
  | { step: { label: string; deltaPaise: number; runningPaise: number; beforePaise: number } }
  | { member: true; label: string }
  | null;

const underline = "cursor-pointer rounded-sm underline decoration-dotted decoration-muted-foreground/60 underline-offset-4 hover:decoration-primary focus-visible:outline-2 focus-visible:outline-ring";

export function SourcedValue({ children, source, className, noSourceLabel = true }: { children: ReactNode; source: Source; className?: string; noSourceLabel?: boolean }) {
  const view = useClaimView();
  if (!source) {
    return (
      <span className={className}>
        {children}
        {noSourceLabel && <span className="ml-1.5 text-xs text-muted-foreground">No source</span>}
      </span>
    );
  }
  if ("pageId" in source) {
    return (
      <button type="button" className={cn(underline, "text-left", className)} onClick={() => view.selectPage(source.pageId, source.highlight ?? null)}>
        {children}
      </button>
    );
  }
  if ("lines" in source) {
    return (
      <button type="button" className={cn(underline, "text-left", className)} onClick={() => view.showLines(source.lines, source.label)}>
        {children}
      </button>
    );
  }
  if ("clause" in source) {
    return <ClausePopover clause={source.clause} className={className}>{children}</ClausePopover>;
  }
  if ("step" in source) {
    const s = source.step;
    return (
      <Popover>
        <PopoverTrigger render={<button type="button" className={cn(underline, "text-left", className)} />}>{children}</PopoverTrigger>
        <PopoverContent className="w-80">
          <PopoverHeader>
            <PopoverTitle>{s.label}</PopoverTitle>
            <PopoverDescription className="tabular-nums">
              {formatInr(s.beforePaise)} {s.deltaPaise < 0 ? "−" : "+"} {formatInr(Math.abs(s.deltaPaise))} = {formatInr(s.runningPaise)}
            </PopoverDescription>
          </PopoverHeader>
          <p className="text-xs text-muted-foreground">Computed by the rules engine in whole paise, rounded half-up to the rupee where the clause applies a percentage.</p>
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Popover>
      <PopoverTrigger render={<button type="button" className={cn(underline, "text-left", className)} />}>{children}</PopoverTrigger>
      <PopoverContent className="w-72">
        <PopoverHeader>
          <PopoverTitle>{source.label}</PopoverTitle>
          <PopoverDescription>From Starr&apos;s core system (GetPolicy), fetched when the claim was processed.</PopoverDescription>
        </PopoverHeader>
      </PopoverContent>
    </Popover>
  );
}

export function SourcedAmount({ paise, source, delta = false, className }: { paise: number | null | undefined; source: Source; delta?: boolean; className?: string }) {
  if (paise == null) return <span className={cn("text-muted-foreground", className)}>Not computed</span>;
  return (
    <SourcedValue source={source} className={cn("tabular-nums", className)}>
      {delta ? formatInrDelta(paise) : formatInr(paise)}
    </SourcedValue>
  );
}

// Money that is an input or a total the officer is typing or comparing (dialogs), not a fact from the file.
export function Amount({ paise, delta = false, className }: { paise: number; delta?: boolean; className?: string }) {
  return <span className={cn("tabular-nums", className)}>{delta ? formatInrDelta(paise) : formatInr(paise)}</span>;
}

export function ClausePopover({ clause, children, className }: { clause: string; children: ReactNode; className?: string }) {
  const { data } = useClaimView();
  const c = data.clauses.find((x) => x.clause === clause);
  return (
    <Popover>
      <PopoverTrigger render={<button type="button" className={cn(underline, className)} aria-label={`Clause ${clause}${c?.title ? `, ${c.title}` : ""}`} />}>{children}</PopoverTrigger>
      <PopoverContent className="w-96">
        <PopoverHeader>
          <PopoverTitle>
            Clause {clause}
            {c?.title ? `: ${c.title}` : ""}
          </PopoverTitle>
          <PopoverDescription>{c ? `${data.policy?.planName ?? c.plan} plan wording, verbatim` : "This clause is not in the plan wording the engine used."}</PopoverDescription>
        </PopoverHeader>
        {c && <blockquote className="border-l-2 pl-3 text-sm leading-relaxed">{c.text}</blockquote>}
      </PopoverContent>
    </Popover>
  );
}

export function ClauseChip({ clause }: { clause: string }) {
  return (
    <ClausePopover clause={clause} className="inline-flex h-5 items-center rounded border px-1.5 font-mono text-[0.7rem] no-underline tabular-nums hover:border-primary hover:text-primary">
      {clause}
    </ClausePopover>
  );
}

export function PageChip({ pageId, highlight, className }: { pageId: string | null; highlight?: Highlight; className?: string }) {
  const view = useClaimView();
  const page = pageId ? view.data.pages.find((p) => p.id === pageId) : null;
  if (!page) return <span className={cn("text-xs text-muted-foreground", className)}>No page</span>;
  const active = view.pageId === page.id;
  return (
    <button
      type="button"
      onClick={() => view.selectPage(page.id, highlight ?? null)}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded border px-1.5 text-[0.7rem] font-medium whitespace-nowrap tabular-nums hover:border-primary hover:text-primary",
        active && "border-primary/60 text-primary",
        className,
      )}
      aria-label={`Open page ${page.number}, ${docLabel(page.docType)}`}
    >
      <FileTextIcon aria-hidden className="size-3" />
      {docLabel(page.docType)} p.{page.number}
    </button>
  );
}

export function ClaimDate({ value }: { value: string | null }) {
  return <span className="tabular-nums">{formatDate(value)}</span>;
}

"use client";

import Link from "next/link";
import { FileTextIcon, ScaleIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { segmentAnswer, type CitationToken } from "@/lib/chat/citations";
import type { ChatSources } from "@/lib/chat/run";
import { cn } from "@/lib/utils";

const chip =
  "mx-0.5 inline-flex h-5 items-center gap-1 rounded-md border border-primary/40 px-1.5 align-baseline text-xs font-medium text-primary tabular-nums hover:bg-primary/10 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

const DOC_LABEL: Record<string, string> = { bill: "Bill", discharge: "Discharge summary", prescription: "Prescription", id: "ID card", lab: "Lab report", other: "Other document" };

function Chip({ token, claimId, sources, onOpenPage }: { token: CitationToken; claimId: string; sources: ChatSources | null; onOpenPage?: (pageId: string) => void }) {
  if (token.kind === "page") {
    const page = sources?.pages.find((p) => p.label === token.label);
    const text = `p.${token.label.slice(1)}`;
    if (!page) return <span className={cn(chip, "pointer-events-none border-border text-muted-foreground")}>{text}</span>;
    const title = `${DOC_LABEL[page.docType ?? "other"] ?? page.docType}, ${page.filename} page ${page.pageNumber}`;
    if (onOpenPage) {
      return (
        <button type="button" className={chip} title={title} onClick={() => onOpenPage(page.pageId)}>
          <FileTextIcon className="size-3" aria-hidden />
          {text}
        </button>
      );
    }
    return (
      <Link className={chip} title={title} href={`/claims/${encodeURIComponent(claimId)}?tab=chat&page=${encodeURIComponent(page.pageId)}`}>
        <FileTextIcon className="size-3" aria-hidden />
        {text}
      </Link>
    );
  }
  const clause = sources?.clauses.find((c) => c.id === token.id);
  if (!clause) return <span className={cn(chip, "pointer-events-none border-border text-muted-foreground")}>{token.id}</span>;
  return (
    <Popover>
      <PopoverTrigger className={chip} aria-label={`Clause ${clause.id}: ${clause.title}`}>
        <ScaleIcon className="size-3" aria-hidden />
        {clause.id}
      </PopoverTrigger>
      <PopoverContent className="w-96 max-w-[90vw]">
        <p className="font-medium">
          Clause {clause.id}: {clause.title}
        </p>
        <p className="text-muted-foreground">{clause.text}</p>
      </PopoverContent>
    </Popover>
  );
}

export function CitedAnswer({ text, claimId, sources, onOpenPage }: { text: string; claimId: string; sources: ChatSources | null; onOpenPage?: (pageId: string) => void }) {
  return (
    <p className="leading-relaxed whitespace-pre-wrap">
      {segmentAnswer(text).map((s, i) =>
        s.kind === "text" ? (
          <span key={i}>{s.text}</span>
        ) : (
          <span key={i} className="whitespace-nowrap">
            {s.tokens.map((t, j) => (
              <Chip key={j} token={t} claimId={claimId} sources={sources} onOpenPage={onOpenPage} />
            ))}
          </span>
        ),
      )}
    </p>
  );
}

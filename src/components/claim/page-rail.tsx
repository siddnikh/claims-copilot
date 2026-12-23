"use client";

import { CheckIcon, CircleAlertIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { pageImageUrl } from "@/api/claim-view";
import { useClaimView } from "@/components/claim/claim-context";
import { docLabel } from "@/lib/claims/provenance";
import { confidenceTooltip } from "@/lib/confidence";
import { cn } from "@/lib/utils";
import type { ViewPage } from "@/components/claim/types";

export function DocumentChecklist() {
  const { data } = useClaimView();
  return (
    <section aria-label="Document checklist" className="flex flex-col gap-1 border-b px-2 pb-2 text-xs">
      <h2 className="font-medium text-muted-foreground">Documents</h2>
      <ul className="flex flex-col gap-0.5">
        {data.checklist.map((c) => (
          <li key={c.docType} className={cn("flex items-center gap-1", c.pages.length === 0 && "text-warning")}>
            {c.pages.length ? <CheckIcon aria-hidden className="size-3 text-success" /> : <CircleAlertIcon aria-hidden className="size-3" />}
            <span className="truncate">{c.label}</span>
            <span className="sr-only">{c.pages.length ? `found on ${c.pages.length} pages` : "missing"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PageMarkers({ page }: { page: ViewPage }) {
  const markers: { label: string; tone: string; tip: string }[] = [];
  if (page.status === "failed") markers.push({ label: "Failed", tone: "text-destructive", tip: page.error ?? "Could not be read" });
  else if (page.status === "pending") markers.push({ label: "Reading", tone: "text-muted-foreground", tip: "This page is still being read" });
  else {
    if (page.band !== "high") markers.push({ label: page.band === "low" ? "Low" : "Check", tone: page.band === "low" ? "text-destructive" : "text-warning", tip: confidenceTooltip(page.confidence) });
    if (page.handwritten) markers.push({ label: "Handwritten", tone: "text-warning", tip: "Handwritten page: check amounts by eye" });
    if (page.language && !/^en/i.test(page.language)) markers.push({ label: page.language, tone: "text-warning", tip: `Page in ${page.language}` });
    if (page.duplicateOfNumber) markers.push({ label: `Copy of p.${page.duplicateOfNumber}`, tone: "text-muted-foreground", tip: "Same bill page submitted twice; counted once" });
  }
  if (!markers.length) return null;
  return (
    <span className="flex flex-wrap justify-center gap-x-1.5 gap-y-0.5">
      {markers.map((m) => (
        <Tooltip key={m.label}>
          <TooltipTrigger render={<span className={cn("text-[0.65rem] leading-tight font-medium", m.tone)} />}>{m.label}</TooltipTrigger>
          <TooltipContent className="max-w-xs">{m.tip}</TooltipContent>
        </Tooltip>
      ))}
    </span>
  );
}

export function PageRail() {
  const view = useClaimView();
  const { data } = view;
  const groups: { documentId: string; filename: string; pages: ViewPage[] }[] = [];
  for (const p of data.pages) {
    const g = groups.at(-1);
    if (g && g.documentId === p.documentId) g.pages.push(p);
    else groups.push({ documentId: p.documentId, filename: p.filename, pages: [p] });
  }
  return (
    <nav aria-label="Pages" className="flex h-full flex-col gap-2 overflow-y-auto py-2">
      <DocumentChecklist />
      {groups.map((g) => (
        <section key={g.documentId} className="flex flex-col gap-1.5 px-2">
          <h3 className="truncate font-mono text-[0.65rem] text-muted-foreground" title={g.filename}>
            {g.filename}
          </h3>
          {g.pages.map((p) => {
            const active = p.id === view.pageId;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => view.selectPage(p.id)}
                aria-current={active ? "page" : undefined}
                aria-label={`Page ${p.number}, ${docLabel(p.docType)}`}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-md border p-1 text-center hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-ring",
                  active && "border-primary ring-1 ring-primary",
                  p.status === "failed" && "border-destructive/60",
                )}
              >
                <span className="relative block h-28 w-full overflow-hidden rounded-sm bg-muted">
                  {!p.missingFile && p.status !== "failed" ? (
                    // eslint-disable-next-line @next/next/no-img-element -- authenticated API image, not a static asset
                    <img src={pageImageUrl(data.claim.id, p.id)} alt="" loading="lazy" className="size-full object-cover object-top" />
                  ) : (
                    <span className="grid size-full place-items-center text-[0.65rem] text-muted-foreground">No image</span>
                  )}
                  <span className="absolute top-0.5 left-0.5 rounded bg-background/90 px-1 text-[0.6rem] font-medium tabular-nums">{p.number}</span>
                </span>
                <span className="text-[0.7rem] font-medium">{docLabel(p.docType)}</span>
                <PageMarkers page={p} />
              </button>
            );
          })}
        </section>
      ))}
    </nav>
  );
}

"use client";

import { useState } from "react";
import { ExternalLinkIcon, MinusIcon, MoveHorizontalIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ShortcutKeys } from "@/components/app/shortcut-sheet";
import { originalFileUrl, pageImageUrl } from "@/api/claim-view";
import { useClaimView } from "@/components/claim/claim-context";
import { docLabel, type Box } from "@/lib/claims/provenance";
import { formatInr } from "@/lib/format";
import { cn } from "@/lib/utils";

export const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5];

type Overlay = { key: string; label: string; value: string; box: Box; selected: boolean; onSelect: () => void };

function ToolButton({ label, combo, onClick, children, disabled }: { label: string; combo?: string; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} disabled={disabled} />}>{children}</TooltipTrigger>
      <TooltipContent className="flex items-center gap-2">
        {label}
        {combo && <ShortcutKeys combo={combo} />}
      </TooltipContent>
    </Tooltip>
  );
}

export function PageViewer({ zoom, setZoom, rotation, setRotation }: { zoom: number; setZoom: (z: number) => void; rotation: number; setRotation: (r: number) => void }) {
  const view = useClaimView();
  const { data, highlight } = view;
  const page = data.pages.find((p) => p.id === view.pageId) ?? null;
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (!page) {
    return <div className="grid h-full place-items-center p-6 text-sm text-muted-foreground">No pages in this claim yet.</div>;
  }
  const src = pageImageUrl(data.claim.id, page.id);
  const imageFailed = failedSrc === src;

  const overlays: Overlay[] = [
    ...data.fields
      .filter((f) => f.pageId === page.id && f.box)
      .map((f) => ({
        key: `field:${f.name}`,
        label: f.label,
        value: f.display ?? f.value ?? "",
        box: f.box!,
        selected: highlight?.kind === "field" && highlight.name === f.name,
        onSelect: () => view.selectPage(page.id, { kind: "field", name: f.name }),
      })),
    ...data.lines
      .filter((l) => l.pageId === page.id && l.box)
      .map((l) => ({
        key: `line:${l.position}`,
        label: `Line ${l.position}`,
        value: `${l.description}, ${formatInr(l.billedPaise)}`,
        box: l.box!,
        selected: highlight?.kind === "line" && highlight.position === l.position,
        onSelect: () => {
          view.selectPage(page.id, { kind: "line", position: l.position });
          view.setTab("lines");
        },
      })),
  ];

  // The bar tells the officer what to look for when no box is stored for the selected value.
  let unmarked: { label: string; value: string; quote: string | null } | null = null;
  if (highlight?.kind === "field") {
    const f = data.fields.find((x) => x.name === highlight.name);
    if (f && f.pageId === page.id && !f.box) unmarked = { label: f.label, value: f.value ?? "", quote: f.sourceText };
  } else if (highlight?.kind === "line") {
    const l = data.lines.find((x) => x.position === highlight.position);
    if (l && l.pageId === page.id && !l.box) unmarked = { label: `Line ${l.position}`, value: `${l.description}, ${formatInr(l.billedPaise)}`, quote: null };
  }

  const zoomIndex = ZOOM_STEPS.indexOf(zoom);
  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
        <ToolButton label="Zoom out" combo="-" onClick={() => setZoom(ZOOM_STEPS[Math.max(0, zoomIndex - 1)])} disabled={zoomIndex <= 0}>
          <MinusIcon />
        </ToolButton>
        <span className="w-11 text-center text-xs tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
        <ToolButton label="Zoom in" combo="+" onClick={() => setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, zoomIndex + 1)])} disabled={zoomIndex >= ZOOM_STEPS.length - 1}>
          <PlusIcon />
        </ToolButton>
        <ToolButton label="Fit width" combo="0" onClick={() => setZoom(1)}>
          <MoveHorizontalIcon />
        </ToolButton>
        <ToolButton label="Rotate 90°" combo="r" onClick={() => setRotation((rotation + 90) % 360)}>
          <RotateCwIcon />
        </ToolButton>
        <span className="ml-2 truncate text-xs text-muted-foreground">
          {docLabel(page.docType)} · page {page.number} of {data.pages.length}
        </span>
        <Button variant="ghost" size="sm" className="ml-auto" render={<a href={originalFileUrl(data.claim.id, page.id)} target="_blank" rel="noopener" />} nativeButton={false}>
          <ExternalLinkIcon data-icon="inline-start" />
          Original file
        </Button>
      </div>
      <p className="sr-only" aria-live="polite">
        {docLabel(page.docType)}, page {page.number} of {data.pages.length}
      </p>
      {unmarked && (
        <div className="shrink-0 border-b bg-primary/5 px-3 py-1.5 text-xs">
          {unmarked.label} read from this page: <span className="font-mono font-medium">{unmarked.value}</span>. Exact location not marked
          {unmarked.quote ? (
            <>
              ; the page reads <q className="font-mono">{unmarked.quote}</q>
            </>
          ) : null}
          .
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto bg-muted/40 p-3">
        {page.status === "failed" || page.missingFile ? (
          <div className="grid h-full place-items-center text-center text-sm">
            <div className="flex max-w-sm flex-col gap-2">
              <p className="font-medium text-destructive">This page could not be read.</p>
              <p className="text-muted-foreground">{page.error ?? "No reason was recorded."} Amounts on it are not in the bill.</p>
            </div>
          </div>
        ) : imageFailed ? (
          <div className="grid h-full place-items-center text-center text-sm text-muted-foreground">
            <p className="max-w-sm">
              This page can&apos;t be shown as an image here. Use <span className="font-medium text-foreground">Original file</span> above to open the upload.
            </p>
          </div>
        ) : (
          <div className="mx-auto" style={{ width: `${zoom * 100}%`, maxWidth: zoom === 1 ? 900 : undefined }}>
            <div className="relative origin-center transition-transform motion-reduce:transition-none" style={{ transform: rotation ? `rotate(${rotation}deg)` : undefined }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API image */}
              <img key={src} src={src} alt={`${docLabel(page.docType)}, page ${page.number}`} className="block w-full rounded-sm bg-background shadow-sm" onError={() => setFailedSrc(src)} />
              {overlays.map((o) => (
                <Tooltip key={o.key}>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        aria-label={`${o.label}, ${o.value}`}
                        onClick={o.onSelect}
                        className={cn(
                          "absolute rounded-[2px] outline-offset-0",
                          o.selected ? "bg-primary/12 outline-2 outline-primary" : "outline-1 outline-primary/30 hover:bg-primary/8 hover:outline-primary/70",
                        )}
                        style={{ left: `${o.box.x * 100}%`, top: `${o.box.y * 100}%`, width: `${o.box.w * 100}%`, height: `${o.box.h * 100}%` }}
                      />
                    }
                  >
                    {o.selected && (
                      <span className="pointer-events-none absolute -top-5 left-0 rounded-sm bg-primary px-1 text-[0.65rem] whitespace-nowrap text-primary-foreground">{o.label} (approximate)</span>
                    )}
                  </TooltipTrigger>
                  <TooltipContent>
                    {o.label}: {o.value}
                  </TooltipContent>
                </Tooltip>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

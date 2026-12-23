"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangleIcon } from "lucide-react";
import { useDefaultLayout } from "react-resizable-panels";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Progress } from "@/components/ui/progress";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { markOpened } from "@/api/claim-view";
import { useShortcuts } from "@/hooks/use-shortcuts";
import { AskTab } from "@/components/claim/ask-tab";
import { CLAIM_TABS, ClaimViewContext, type ClaimTab, type ClaimViewApi, type Highlight } from "@/components/claim/claim-context";
import { ClaimHeader } from "@/components/claim/claim-header";
import { DecisionBar } from "@/components/claim/decision-bar";
import { HistoryTab } from "@/components/claim/history-tab";
import { IdentityTab } from "@/components/claim/identity-tab";
import { LinesTab } from "@/components/claim/lines-tab";
import { PageRail } from "@/components/claim/page-rail";
import { PageViewer, ZOOM_STEPS } from "@/components/claim/page-viewer";
import { SignalsTab } from "@/components/claim/signals-tab";
import { SummaryTab } from "@/components/claim/summary-tab";
import type { ClaimViewData } from "@/components/claim/types";

const TAB_LABEL: Record<ClaimTab, string> = { summary: "Summary", lines: "Lines", fraud: "Signals", identity: "Identity", history: "History", chat: "Ask" };

export type InitialState = { pageId?: string; tab?: string; field?: string; line?: number };

function useOpenedChecks(key: string) {
  const storageKey = `cc-checks:${key}`;
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage only exists after mount
      if (raw) setOpened(new Set(JSON.parse(raw) as string[]));
    } catch {}
  }, [storageKey]);
  const mark = useCallback(
    (id: string) =>
      setOpened((prev) => {
        if (prev.has(id)) return prev;
        const next = new Set(prev).add(id);
        try {
          sessionStorage.setItem(storageKey, JSON.stringify([...next]));
        } catch {}
        return next;
      }),
    [storageKey],
  );
  return [opened, mark] as const;
}

// localStorage only exists in the browser; on the server the default layout renders.
const layoutStorage = {
  getItem: (key: string) => (typeof window === "undefined" ? null : window.localStorage.getItem(key)),
  setItem: (key: string, value: string) => {
    if (typeof window !== "undefined") window.localStorage.setItem(key, value);
  },
};

function replaceQuery(params: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(params)) {
    if (v == null) url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  window.history.replaceState(window.history.state, "", url);
}

export function ClaimView({ data, initial }: { data: ClaimViewData; initial: InitialState }) {
  const firstPage = (data.pages.find((p) => p.docType === "bill" && p.status === "done") ?? data.pages.find((p) => p.status === "done") ?? data.pages[0])?.id ?? null;
  const initialField = initial.field ? data.fields.find((f) => f.name === initial.field) : undefined;
  const initialLine = initial.line != null ? data.lines.find((l) => l.position === initial.line) : undefined;
  const [pageId, setPageId] = useState<string | null>(
    (initial.pageId && data.pages.some((p) => p.id === initial.pageId) ? initial.pageId : null) ?? initialField?.pageId ?? initialLine?.pageId ?? firstPage,
  );
  const [highlight, setHighlight] = useState<Highlight>(initialField ? { kind: "field", name: initialField.name } : initialLine ? { kind: "line", position: initialLine.position } : null);
  const [tab, setTabState] = useState<ClaimTab>(CLAIM_TABS.includes(initial.tab as ClaimTab) ? (initial.tab as ClaimTab) : initialLine ? "lines" : "summary");
  const [lineFilter, setLineFilter] = useState<{ positions: number[]; label: string } | null>(null);
  const [disputed, setDisputed] = useState<Set<number>>(() => new Set());
  const [selectedLine, setSelectedLine] = useState<number | null>(initialLine?.position ?? null);
  const [openedChecks, markCheck] = useOpenedChecks(`${data.claim.id}:${data.adjudication?.id ?? "none"}`);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  // Pane widths are saved per officer in this browser (UX spec 3.3).
  const layout = useDefaultLayout({ id: `claim-view-${data.viewer.id}`, storage: layoutStorage });

  useEffect(() => {
    markOpened(data.claim.id).catch(() => {});
  }, [data.claim.id]);

  const setTab = useCallback((t: ClaimTab) => {
    setTabState(t);
    replaceQuery({ tab: t === "summary" ? null : t });
  }, []);

  const selectPage = useCallback(
    (id: string, h: Highlight = null) => {
      setPageId(id);
      setHighlight(h);
      replaceQuery({ page: id, field: h?.kind === "field" ? h.name : null, line: h?.kind === "line" ? String(h.position) : null });
      // Opening a page that a check item points at counts as having looked at it.
      for (const c of data.checks) if ("pageId" in c.target && c.target.pageId === id) markCheck(c.id);
    },
    [data.checks, markCheck],
  );

  const showLines = useCallback(
    (positions: number[], label: string) => {
      setLineFilter(positions.length ? { positions, label } : null);
      setTab("lines");
    },
    [setTab],
  );

  const api: ClaimViewApi = useMemo(
    () => ({
      data,
      pageId,
      highlight,
      tab,
      lineFilter,
      disputed,
      openedChecks,
      selectPage,
      showLines,
      clearLineFilter: () => setLineFilter(null),
      setTab,
      toggleDisputed: (p) =>
        setDisputed((prev) => {
          const next = new Set(prev);
          if (next.has(p)) next.delete(p);
          else next.add(p);
          return next;
        }),
      markCheck,
    }),
    [data, pageId, highlight, tab, lineFilter, disputed, openedChecks, selectPage, showLines, setTab, markCheck],
  );

  const pageIndex = data.pages.findIndex((p) => p.id === pageId);
  const goPage = (delta: number) => {
    const next = data.pages[pageIndex + delta];
    if (next) selectPage(next.id);
  };
  const visibleLines = lineFilter ? data.lines.filter((l) => lineFilter.positions.includes(l.position)) : data.lines;
  const moveLine = (delta: number) => {
    const i = visibleLines.findIndex((l) => l.position === selectedLine);
    const next = visibleLines[Math.min(visibleLines.length - 1, Math.max(0, i + delta))];
    if (next) {
      setSelectedLine(next.position);
      document.querySelector(`[data-line="${next.position}"]`)?.scrollIntoView({ block: "nearest" });
    }
  };
  const zoomBy = (dir: number) => {
    const i = ZOOM_STEPS.indexOf(zoom);
    setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + dir))]);
  };

  useShortcuts([
    { combo: "[", handler: () => goPage(-1) },
    { combo: "]", handler: () => goPage(1) },
    { combo: "-", handler: () => zoomBy(-1) },
    { combo: "+", handler: () => zoomBy(1) },
    { combo: "=", handler: () => zoomBy(1) },
    { combo: "0", handler: () => setZoom(1) },
    { combo: "r", handler: () => setRotation((r) => (r + 90) % 360) },
    ...CLAIM_TABS.map((t, i) => ({ combo: `alt+${i + 1}`, handler: () => setTab(t) })),
    { combo: "j", handler: () => tab === "lines" && moveLine(1) },
    { combo: "k", handler: () => tab === "lines" && moveLine(-1) },
    {
      combo: "enter",
      handler: () => {
        const l = data.lines.find((x) => x.position === selectedLine);
        if (tab === "lines" && l?.pageId) selectPage(l.pageId, { kind: "line", position: l.position });
      },
    },
    { combo: "x", handler: () => tab === "lines" && selectedLine != null && api.toggleDisputed(selectedLine) },
  ]);

  const failed = data.pages.filter((p) => p.status === "failed");
  const processing = data.claim.status === "queued" || data.claim.status === "processing";

  return (
    <ClaimViewContext value={api}>
      <div className="flex h-[calc(100svh-8.5rem)] min-h-[600px] flex-col gap-3">
        <ClaimHeader />
        <ResizablePanelGroup
          orientation="horizontal"
          className="min-h-0 flex-1 rounded-lg border"
          id={`claim-view-${data.viewer.id}`}
          defaultLayout={layout.defaultLayout}
          onLayoutChanged={layout.onLayoutChanged}
        >
          <ResizablePanel id="rail" defaultSize="9%" minSize="7%" maxSize="18%" className="hidden xl:block">
            <PageRail />
          </ResizablePanel>
          <ResizableHandle className="hidden xl:flex" />
          <ResizablePanel id="viewer" defaultSize="47%" minSize="25%">
            <div className="flex h-full flex-col">
              <div className="border-b px-2 py-1.5 xl:hidden">
                <label className="flex items-center gap-2 text-xs">
                  Page
                  <select className="rounded border bg-background px-1 py-0.5" value={pageId ?? ""} onChange={(e) => selectPage(e.target.value)}>
                    {data.pages.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.number}. {p.docType ?? "page"} ({p.filename})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="min-h-0 flex-1">
                <PageViewer zoom={zoom} setZoom={setZoom} rotation={rotation} setRotation={setRotation} />
              </div>
            </div>
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel id="detail" defaultSize="44%" minSize="30%">
            <div className="flex h-full flex-col">
              {processing ? (
                <div className="flex flex-col gap-3 p-4 text-sm">
                  <p>
                    Reading pages: {data.pages.filter((p) => p.status !== "pending").length} of {data.pages.length}. The proposal appears when all pages are read.
                  </p>
                  <Progress value={data.claim.progress} aria-label="Progress" />
                </div>
              ) : (
                <Tabs value={tab} onValueChange={(v) => setTab(v as ClaimTab)} className="min-h-0 flex-1 flex-col gap-0">
                  <TabsList variant="line" className="w-full justify-start border-b px-2">
                    {CLAIM_TABS.map((t, i) => (
                      <TabsTrigger key={t} value={t} className="flex-none px-2" title={`Alt+${i + 1}`}>
                        {TAB_LABEL[t]}
                        {t === "fraud" && data.signals.some((s) => s.severity !== "low") && <span className="size-1.5 rounded-full bg-warning" aria-label="has signals needing review" />}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    {data.claim.status === "failed" && (
                      <Alert variant="destructive" className="mb-4">
                        <AlertTriangleIcon />
                        <AlertTitle>Processing stopped at {data.claim.stage.replace(/_/g, " ")}</AlertTitle>
                        <AlertDescription>{data.claim.error?.split("\n")[0] ?? "No reason was recorded."} Pages already read are shown.</AlertDescription>
                      </Alert>
                    )}
                    {failed.length > 0 && (
                      <Alert className="mb-4 border-warning/50">
                        <AlertTriangleIcon className="text-warning" />
                        <AlertTitle>
                          {failed.length} of {data.pages.length} pages could not be read
                        </AlertTitle>
                        <AlertDescription>Amounts exclude them. Open page {failed.map((p) => p.number).join(", ")} to check by eye.</AlertDescription>
                      </Alert>
                    )}
                    <TabsContent value="summary">
                      <SummaryTab />
                    </TabsContent>
                    <TabsContent value="lines">
                      <LinesTab selected={selectedLine} onSelect={setSelectedLine} />
                    </TabsContent>
                    <TabsContent value="fraud">
                      <SignalsTab />
                    </TabsContent>
                    <TabsContent value="identity">
                      <IdentityTab />
                    </TabsContent>
                    <TabsContent value="history">
                      <HistoryTab />
                    </TabsContent>
                    <TabsContent value="chat">
                      <AskTab />
                    </TabsContent>
                  </div>
                </Tabs>
              )}
              <DecisionBar />
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </ClaimViewContext>
  );
}

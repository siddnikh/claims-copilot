"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ChevronDownIcon, FilePlus2Icon, InboxIcon, Loader2Icon, PlayIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { assignClaims, assignToMe, pickNextClaim, retryClaim } from "@/api/claims";
import { PageHeader } from "@/components/app/page-header";
import { ShortcutKeys } from "@/components/app/shortcut-sheet";
import { useCurrentUser } from "@/components/app/user-provider";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { useShortcuts, type Shortcut } from "@/hooks/use-shortcuts";
import { can } from "@/lib/auth/roles";
import { DECIDED_RANGE_LABEL, hasFilters, QUEUE_TABS, queueHref, TAB_LABEL, type QueueParams, type QueueTab } from "@/lib/claims/queue-params";
import type { QueueResult, QueueRow } from "@/lib/claims/queue";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { QueueFiltersBar } from "@/app/(app)/claims/_components/queue-filters";
import { claimHref, QueueTable } from "@/app/(app)/claims/_components/queue-table";

const REFRESH_MS = 30_000;
const CALLOUT_KEY = "cc-queue-callout-dismissed";

function useNow(intervalMs: number) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the clock only starts after mount, so server and client HTML agree
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

// Refetches the server-rendered queue every 30 s while the tab is visible, and at once when it becomes visible again.
function useAutoRefresh(generatedAt: string | null) {
  const router = useRouter();
  const last = useRef(generatedAt);
  useEffect(() => {
    last.current = generatedAt;
  }, [generatedAt]);
  useEffect(() => {
    const stale = () => !last.current || Date.now() - Date.parse(last.current) >= REFRESH_MS - 1000;
    const tick = () => {
      if (document.visibilityState === "visible" && stale()) router.refresh();
    };
    const t = setInterval(tick, 5_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [router]);
}

function emptyCopy(tab: QueueTab, params: QueueParams): { title: string; description: string } {
  switch (tab) {
    case "mine":
      return { title: "Nothing assigned to you", description: "Pick the next claim to start, or check Needs review." };
    case "unassigned":
      return {
        title: "Every ready claim has an owner",
        description: "New claims appear here when their pages have been read, usually within 10 minutes of upload.",
      };
    case "needs_review":
      return {
        title: "Nothing needs review",
        description: "Claims the copilot sent back, claims with a high fraud signal, and claims with pages it couldn't read or wasn't sure about appear here.",
      };
    case "awaiting":
      return { title: "No claims are waiting for documents", description: "When an officer raises a query for missing documents, the claim waits here until they arrive." };
    case "signoff":
      return { title: "No rejections are waiting for sign-off", description: "Rejections need Claims Review Committee approval. In the pilot, a team lead signs off here." };
    case "processing":
      return { title: "No claims are being read", description: "Register a claim to upload its files. Its pages are read here, with progress, before it reaches the queue." };
    case "decided":
      return { title: `No claims decided ${params.range === "today" ? "today" : DECIDED_RANGE_LABEL[params.range].toLowerCase()}`, description: "Decided claims appear here with their core system status." };
  }
}

export function QueueView({ params, data, error }: { params: QueueParams; data: QueueResult | null; error: string | null }) {
  const router = useRouter();
  const user = useCurrentUser();
  const [navigating, startNavigation] = useTransition();
  const [refreshing, startRefresh] = useTransition();
  const [picking, setPicking] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [callout, setCallout] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const firstFilterRef = useRef<HTMLButtonElement>(null);
  const now = useNow(5_000);
  useAutoRefresh(data?.generatedAt ?? null);

  const canPick = can(user.role, "claims.pick");
  const canRegister = can(user.role, "claims.register");
  const canReassign = can(user.role, "claims.reassign");
  const canRetry = can(user.role, "claims.retry");
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const selected = Math.max(0, rows.findIndex((r) => r.id === selectedId));
  const selectedRow: QueueRow | undefined = rows[selected];

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage only exists after mount
      setCallout(localStorage.getItem(CALLOUT_KEY) !== "1");
    } catch {}
  }, []);

  const dismissCallout = () => {
    setCallout(false);
    try {
      localStorage.setItem(CALLOUT_KEY, "1");
    } catch {}
  };

  const navigate = (next: QueueParams) => {
    setChecked(new Set());
    startNavigation(() => router.push(queueHref(next, user.role), { scroll: false }));
  };

  const refresh = () => startRefresh(() => router.refresh());

  const pickNext = async () => {
    if (!canPick || picking) return;
    setPicking(true);
    try {
      const res = await pickNextClaim();
      if (res.claim) {
        toast.success(`${res.claim.externalId} is assigned to you.`);
        router.push(claimHref(res.claim.id));
      } else {
        toast(
          res.processing > 0
            ? `No unassigned claims ready. ${res.processing} ${res.processing === 1 ? "is" : "are"} still being read.`
            : "No unassigned claims ready, and none are being read.",
        );
        refresh();
      }
    } catch (e) {
      toast.error(`Couldn't pick the next claim: ${(e as Error).message}`);
    } finally {
      setPicking(false);
    }
  };

  const assignSelectedToMe = async () => {
    const row = selectedRow;
    if (!canPick || !row) return;
    if (row.assignee?.id === user.id) return void toast(`${row.externalId} is already yours.`);
    if (row.assignee) return void toast(`${row.assignee.name} is working on ${row.externalId}.`);
    try {
      await assignToMe(row.id);
      toast.success(`${row.externalId} is assigned to you.`);
      refresh();
    } catch (e) {
      toast.error(`Couldn't assign ${row.externalId}: ${(e as Error).message}`);
    }
  };

  const bulkAssign = async (assigneeId: string | null, name: string) => {
    const ids = [...checked];
    try {
      const res = await assignClaims(ids, assigneeId);
      const moved = res.assigned.length;
      if (moved) toast.success(`${moved} ${moved === 1 ? "claim" : "claims"} ${assigneeId ? `assigned to ${name}` : "unassigned"}.`);
      if (res.skipped.length) {
        toast.warning(`${res.skipped.length} skipped: ${res.skipped.map((s) => `${s.externalId ?? s.id} (${s.reason})`).join(", ")}.`);
      }
      setChecked(new Set());
      refresh();
    } catch (e) {
      toast.error(`Couldn't assign the claims: ${(e as Error).message}`);
    }
  };

  const retry = async (row: QueueRow) => {
    setRetrying(row.id);
    try {
      await retryClaim(row.id);
      toast.success(`${row.externalId} is being read again.`);
      refresh();
    } catch (e) {
      toast.error(`Couldn't retry ${row.externalId}: ${(e as Error).message}`);
    } finally {
      setRetrying(null);
    }
  };

  const move = (delta: number) => {
    if (!rows.length) return;
    const next = Math.min(rows.length - 1, Math.max(0, selected + delta));
    setSelectedId(rows[next].id);
  };

  const shortcuts: Shortcut[] = [
    { combo: "j", handler: () => move(1) },
    { combo: "k", handler: () => move(-1) },
    { combo: "enter", handler: () => selectedRow && router.push(claimHref(selectedRow.id)) },
    { combo: "n", handler: () => void pickNext() },
    { combo: "a", handler: () => void assignSelectedToMe() },
    { combo: "/", handler: () => searchRef.current?.focus() },
    { combo: "f", handler: () => firstFilterRef.current?.focus() },
    ...QUEUE_TABS.map((t, i) => ({ combo: String(i + 1), handler: () => navigate({ ...params, tab: t }) })),
  ];
  useShortcuts(shortcuts);

  const tab = params.tab;
  const filtered = hasFilters(params.filters);
  const copy = emptyCopy(tab, params);

  const pickButton = canPick && (
    <Button onClick={pickNext} disabled={picking}>
      {picking ? <Loader2Icon aria-hidden className="animate-spin motion-reduce:animate-none" /> : <PlayIcon aria-hidden />}
      Pick next claim
      <ShortcutKeys combo="n" />
    </Button>
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Claims"
        description={
          data && now ? (
            <span className="inline-flex items-center gap-1.5 tabular-nums" aria-live="polite">
              Updated {formatRelative(data.generatedAt, now)}
              {(refreshing || navigating) && <Loader2Icon aria-label="Refreshing" className="size-3 animate-spin motion-reduce:animate-none" />}
            </span>
          ) : (
            "\u00a0"
          )
        }
        actions={
          <>
            {canRegister && (
              <Link href="/claims/new" className={buttonVariants({ variant: "outline" })}>
                <FilePlus2Icon aria-hidden />
                Register claim
              </Link>
            )}
            {pickButton}
          </>
        }
      />

      {callout && canPick && (
        <div className="flex items-center gap-3 rounded-lg border border-primary/30 px-3 py-2 text-sm">
          <span className="flex-1">
            <strong className="font-medium">Pick next claim</strong> gives you the oldest ready claim in your queue. Press <ShortcutKeys combo="?" /> for keyboard shortcuts.
          </span>
          <Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={dismissCallout}>
            <XIcon />
          </Button>
        </div>
      )}

      <nav aria-label="Queue tabs" className="-mb-px flex gap-1 overflow-x-auto border-b">
        {QUEUE_TABS.map((t, i) => {
          const active = t === tab;
          const count = data?.counts[t];
          return (
            <Link
              key={t}
              href={queueHref({ ...params, tab: t, filters: params.filters }, user.role)}
              scroll={false}
              aria-current={active ? "page" : undefined}
              title={`${TAB_LABEL[t]} (${i + 1})`}
              onClick={() => setChecked(new Set())}
              className={cn(
                "flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-2.5 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground",
                active && "border-primary font-medium text-foreground",
              )}
            >
              {TAB_LABEL[t]}
              {count != null && (
                <span className={cn("rounded-full bg-muted px-1.5 text-xs tabular-nums", active && "bg-primary/10 text-primary")}>{count}</span>
              )}
            </Link>
          );
        })}
      </nav>

      <QueueFiltersBar
        params={params}
        assignees={data?.assignees ?? []}
        showAssignee={user.role !== "officer" || tab !== "mine"}
        onChange={navigate}
        searchRef={searchRef}
        firstFilterRef={firstFilterRef}
      />

      {canReassign && checked.size > 0 && (
        <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-1.5 text-sm">
          <span className="tabular-nums">{checked.size} selected</span>
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>
              Assign to…
              <ChevronDownIcon aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-48">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Active officers and leads</DropdownMenuLabel>
                {(data?.assignees ?? []).map((a) => (
                  <DropdownMenuItem key={a.id} onClick={() => bulkAssign(a.id, a.name)}>
                    {a.name}
                    {a.id === user.id && <span className="text-muted-foreground">(you)</span>}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => bulkAssign(null, "")}>Unassign</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button size="sm" variant="ghost" onClick={() => setChecked(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Couldn&apos;t load claims: {error}</AlertTitle>
          <AlertDescription>Your filters are kept.</AlertDescription>
          <AlertAction>
            <Button size="sm" variant="outline" onClick={refresh} disabled={refreshing}>
              <RefreshCwIcon aria-hidden className={cn(refreshing && "animate-spin motion-reduce:animate-none")} />
              Retry
            </Button>
          </AlertAction>
        </Alert>
      ) : rows.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <InboxIcon />
            </EmptyMedia>
            <EmptyTitle>{filtered ? "No claims match these filters." : copy.title}</EmptyTitle>
            {!filtered && <EmptyDescription>{copy.description}</EmptyDescription>}
          </EmptyHeader>
          {filtered ? (
            <EmptyContent>
              <Button variant="outline" onClick={() => navigate({ ...params, filters: {} })}>
                Clear filters
              </Button>
            </EmptyContent>
          ) : tab === "mine" && pickButton ? (
            <EmptyContent>{pickButton}</EmptyContent>
          ) : tab === "processing" && canRegister ? (
            <EmptyContent>
              <Link href="/claims/new" className={buttonVariants({ variant: "outline" })}>
                <FilePlus2Icon aria-hidden />
                Register claim
              </Link>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : (
        <div className={cn("flex flex-col gap-2 transition-opacity", navigating && "opacity-60")}>
          <QueueTable
            rows={rows}
            tab={tab}
            now={data!.generatedAt}
            selected={selected}
            onSelect={(i) => setSelectedId(rows[i]?.id ?? null)}
            checked={checked}
            onCheck={(id, on) =>
              setChecked((prev) => {
                const next = new Set(prev);
                if (on) next.add(id);
                else next.delete(id);
                return next;
              })
            }
            selectable={canReassign}
            canRetry={canRetry}
            onRetry={retry}
            retrying={retrying}
          />
          {data!.limited && (
            <p className="text-sm text-muted-foreground tabular-nums">
              Showing the first {rows.length} of {data!.total}. Narrow the list with filters.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

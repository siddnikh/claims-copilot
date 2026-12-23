"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { CalculatorIcon, CalendarX2Icon, CopyIcon, FileWarningIcon, RotateCcwIcon, UserXIcon, type LucideIcon } from "lucide-react";
import { DecisionBadge } from "@/components/app/decision-badge";
import { SlaChip } from "@/components/app/sla-chip";
import { StatusChip } from "@/components/app/status-chip";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { FRAUD_LABEL, PLAN_LABEL, type QueueTab } from "@/lib/claims/queue-params";
import type { QueueRow } from "@/lib/claims/queue";
import { formatDate, formatInr, formatTime, toDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { COLUMNS } from "@/app/(app)/claims/_components/columns";

const FRAUD_ICON: Record<string, LucideIcon> = {
  duplicate_bill: CopyIcon,
  impossible_dates: CalendarX2Icon,
  total_mismatch: CalculatorIcon,
  name_age_mismatch: UserXIcon,
};

const DAY_MS = 86_400_000;

export const claimHref = (id: string) => `/claims/${encodeURIComponent(id)}`;

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join("");
}

function Flags({ row }: { row: QueueRow }) {
  const pages = row.pagesToCheck + row.failedPages;
  if (row.fraudTypes.length === 0 && pages === 0) return <span className="text-muted-foreground">None</span>;
  return (
    <span className="flex items-center gap-1.5">
      {row.fraudTypes.map((t) => {
        const Icon = FRAUD_ICON[t] ?? FileWarningIcon;
        return (
          <Tooltip key={t}>
            <TooltipTrigger render={<span className="inline-flex text-destructive" />}>
              <Icon aria-hidden className="size-4" />
              <span className="sr-only">{FRAUD_LABEL[t] ?? t}</span>
            </TooltipTrigger>
            <TooltipContent>{FRAUD_LABEL[t] ?? t}</TooltipContent>
          </Tooltip>
        );
      })}
      {pages > 0 && (
        <Tooltip>
          <TooltipTrigger render={<span className="inline-flex items-center gap-0.5 text-xs text-warning tabular-nums" />}>
            <FileWarningIcon aria-hidden className="size-4" />
            {pages}
            <span className="sr-only"> pages need a look</span>
          </TooltipTrigger>
          <TooltipContent className="max-w-xs">
            {[
              row.failedPages ? `${row.failedPages} ${row.failedPages === 1 ? "page" : "pages"} could not be read` : null,
              row.pagesToCheck ? `${row.pagesToCheck} ${row.pagesToCheck === 1 ? "page needs" : "pages need"} a look (low confidence, handwritten or not in English)` : null,
            ]
              .filter(Boolean)
              .join(". ")}
            .
          </TooltipContent>
        </Tooltip>
      )}
    </span>
  );
}

function Letter({ row, now }: { row: QueueRow; now: string }) {
  if (!row.letterAt) return <span className="text-muted-foreground">No letter recorded</span>;
  const days = Math.max(0, Math.floor((toDate(now).getTime() - toDate(row.letterAt).getTime()) / DAY_MS));
  const overdue = row.reminderDueAt && toDate(row.reminderDueAt).getTime() <= toDate(now).getTime();
  return (
    <span className="flex flex-col text-xs tabular-nums">
      <span>Sent {days === 0 ? "today" : `${days} ${days === 1 ? "day" : "days"} ago`}</span>
      <span className={cn("text-muted-foreground", overdue && "font-medium text-warning")}>
        {overdue ? "Reminder due now" : `Reminder ${formatDate(row.reminderDueAt)}`}
      </span>
    </span>
  );
}

export function QueueTable({
  rows,
  tab,
  now,
  selected,
  onSelect,
  checked,
  onCheck,
  selectable,
  canRetry,
  onRetry,
  retrying,
}: {
  rows: QueueRow[];
  tab: QueueTab;
  now: string;
  selected: number;
  onSelect: (index: number) => void;
  checked: Set<string>;
  onCheck: (id: string, on: boolean) => void;
  selectable: boolean;
  canRetry: boolean;
  onRetry: (row: QueueRow) => void;
  retrying: string | null;
}) {
  const router = useRouter();
  const body = useRef<HTMLTableSectionElement>(null);

  useEffect(() => {
    body.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const allChecked = selectable && rows.length > 0 && rows.every((r) => checked.has(r.id));

  return (
    // The table scrolls inside its own box so the header can stick: Table's wrapper scrolls horizontally, which
    // stops a sticky header from following the page.
    <div className="rounded-lg border [&>[data-slot=table-container]]:max-h-[calc(100svh-16rem)]">
      <Table className="table-fixed">
        <TableHeader className="sticky top-0 z-10 bg-background shadow-[0_1px_0_var(--border)]">
          <TableRow className="hover:bg-transparent">
            {selectable && (
              <TableHead className="w-9">
                <Checkbox
                  aria-label="Select every claim on this page"
                  checked={allChecked}
                  onCheckedChange={(on) => rows.forEach((r) => onCheck(r.id, on))}
                />
              </TableHead>
            )}
            {COLUMNS.map((c) => (
              <TableHead key={c.key} className={cn(c.width, "align" in c && c.align === "right" && "text-right", "text-muted-foreground")}>
                {c.key === "proposed" && tab === "awaiting" ? "Letter" : c.label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody ref={body}>
          {rows.map((row, i) => (
            <TableRow
              key={row.id}
              data-index={i}
              data-state={i === selected ? "selected" : undefined}
              aria-selected={i === selected}
              className={cn("h-10 cursor-pointer", i === selected && "outline-2 -outline-offset-2 outline-ring")}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("a,button,[role=checkbox]")) return;
                onSelect(i);
                if (e.metaKey || e.ctrlKey) window.open(claimHref(row.id), "_blank", "noopener");
                else router.push(claimHref(row.id));
              }}
            >
              {selectable && (
                <TableCell>
                  <Checkbox aria-label={`Select ${row.externalId}`} checked={checked.has(row.id)} onCheckedChange={(on) => onCheck(row.id, on)} />
                </TableCell>
              )}
              <TableCell>
                <Link href={claimHref(row.id)} className="font-mono text-xs font-medium hover:underline" onFocus={() => onSelect(i)}>
                  {row.externalId}
                </Link>
              </TableCell>
              <TableCell className="truncate">
                <span className="truncate">{row.patientName ?? <span className="text-muted-foreground">Not read yet</span>}</span>
                {(row.patientAge != null || row.patientGender) && (
                  <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">
                    {[row.patientAge, row.patientGender?.[0]?.toUpperCase()].filter((v) => v != null && v !== "").join(" · ")}
                  </span>
                )}
              </TableCell>
              <TableCell>
                {row.plan ? (
                  <Tooltip>
                    <TooltipTrigger render={<span className="cursor-default" />}>{PLAN_LABEL[row.plan] ?? row.plan}</TooltipTrigger>
                    <TooltipContent>{row.sumInsuredPaise != null ? `Sum insured ${formatInr(row.sumInsuredPaise)}` : "Sum insured not known"}</TooltipContent>
                  </Tooltip>
                ) : (
                  <span className="text-muted-foreground">Unknown</span>
                )}
              </TableCell>
              <TableCell>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate" title={row.hospital ?? undefined}>
                    {row.hospital ?? <span className="text-muted-foreground">Not read yet</span>}
                  </span>
                  {!row.network && (
                    <Badge variant="outline" className="shrink-0 text-muted-foreground">
                      Non-network
                    </Badge>
                  )}
                </span>
              </TableCell>
              <TableCell className="text-right tabular-nums">{row.billedPaise != null ? formatInr(row.billedPaise) : <span className="text-muted-foreground">-</span>}</TableCell>
              <TableCell>
                {tab === "awaiting" ? (
                  <Letter row={row} now={now} />
                ) : row.decision ? (
                  <DecisionBadge decision={row.decision} payablePaise={row.payablePaise} />
                ) : (
                  <span className="text-muted-foreground">Not proposed yet</span>
                )}
              </TableCell>
              <TableCell>
                <Flags row={row} />
              </TableCell>
              <TableCell>
                <SlaChip receivedAt={row.receivedAt} now={now} />
              </TableCell>
              <TableCell>
                <span className="flex min-w-0 items-center gap-1.5">
                  <StatusChip chip={row.chip} className="min-w-0" />
                  {row.chip.kind === "failed" && row.status === "failed" && canRetry && (
                    <Button size="xs" variant="outline" disabled={retrying === row.id} onClick={() => onRetry(row)}>
                      <RotateCcwIcon aria-hidden />
                      {retrying === row.id ? "Retrying" : "Retry"}
                    </Button>
                  )}
                </span>
              </TableCell>
              <TableCell>
                {row.assignee ? (
                  <span className="flex min-w-0 items-center gap-1.5" title={row.assignedAt ? `Since ${formatDate(row.assignedAt)}, ${formatTime(row.assignedAt)}` : undefined}>
                    <Avatar size="sm">
                      <AvatarFallback>{initials(row.assignee.name)}</AvatarFallback>
                    </Avatar>
                    <span className="truncate">{row.assignee.name}</span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">Unassigned</span>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

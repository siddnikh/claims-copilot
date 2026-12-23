import { Suspense } from "react";
import Link from "next/link";
import { forbidden, notFound } from "next/navigation";
import { ArrowLeftIcon, InboxIcon } from "lucide-react";
import { DecisionBadge } from "@/components/app/decision-badge";
import { PageHeader } from "@/components/app/page-header";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { Badge } from "@/components/ui/badge";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireCapability } from "@/lib/auth/dal";
import { formatDate, formatDateTime, formatInr } from "@/lib/format";
import { formatHours, isMemberKey, memberLabel, memberRows, metricsSearch, parseMetricsQuery, reasonLabel } from "@/lib/metrics";
import { getMetrics, officerNames, scopeQuery } from "@/lib/metrics-store";
import { SLA_DAYS } from "@/lib/sla";
import { cn } from "@/lib/utils";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function MetricClaimsContent({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireCapability("metrics.own", "/metrics");
  const raw = await searchParams;
  const metric = typeof raw.metric === "string" ? raw.metric : "";
  if (!isMemberKey(metric)) notFound();
  const query = scopeQuery(parseMetricsQuery(raw), user);
  if (!query.team && (metric === "planted" || metric.startsWith("officer:"))) forbidden();

  const now = new Date();
  const [result, names] = await Promise.all([getMetrics(query, now), officerNames()]);
  const rows = memberRows(result, metric, now);
  const back = `/metrics?${metricsSearch({ ...query, officer: query.team ? query.officer : undefined })}`;
  const label = memberLabel(metric, (id) => names.get(id) ?? "unknown officer");
  const isOpen = metric.startsWith("ageing:") || metric === "overdue_open";

  return (
    <div className="flex flex-col gap-6">
      <Link href={back} className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-4" aria-hidden />
        Back to metrics
      </Link>
      <PageHeader
        title={label}
        description={
          <span className="tabular-nums">
            {rows.length} {rows.length === 1 ? "claim" : "claims"}
            {isOpen ? `, as of ${formatDateTime(now)}` : `, decided ${formatDateTime(result.range.from)} to ${formatDateTime(result.range.to)}`}. These are exactly the claims behind the number on the metrics page.
          </span>
        }
      />
      {rows.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <InboxIcon />
            </EmptyMedia>
            <EmptyTitle>No claims in this group</EmptyTitle>
            <EmptyDescription>Nothing matches this number for the selected period and filters.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Claim</TableHead>
              <TableHead>Officer</TableHead>
              <TableHead>Received</TableHead>
              <TableHead>{isOpen ? "Clock" : "Decided"}</TableHead>
              {!isOpen && <TableHead className="text-right">Turnaround</TableHead>}
              <TableHead>Copilot</TableHead>
              {!isOpen && <TableHead>Officer decision</TableHead>}
              {!isOpen && <TableHead>Override reason</TableHead>}
              <TableHead className="text-right">Model cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="font-medium">
                  <Link className="text-primary hover:underline" href={`/claims/${encodeURIComponent(r.id)}`}>
                    {r.externalId}
                  </Link>
                  {r.planted && query.team && (
                    <Badge variant="outline" className="ml-2">
                      Planted test
                    </Badge>
                  )}
                </TableCell>
                <TableCell>{r.officerId ? (names.get(r.officerId) ?? "Unknown") : <span className="text-muted-foreground">Unassigned</span>}</TableCell>
                <TableCell className="tabular-nums">{formatDate(r.receivedAt)}</TableCell>
                <TableCell className={cn("tabular-nums", r.overBy > 0 && "text-destructive")}>
                  {isOpen ? `Day ${r.slaDay} of ${SLA_DAYS}` : formatDateTime(r.decidedAt)}
                  {!isOpen && r.overBy > 0 && <span className="block text-xs">Day {r.slaDay}, {r.overBy} over</span>}
                </TableCell>
                {!isOpen && <TableCell className="text-right tabular-nums">{formatHours(r.turnaroundHours)}</TableCell>}
                <TableCell>{r.copilotDecision ? <DecisionBadge decision={r.copilotDecision} payablePaise={r.copilotPayablePaise} /> : <span className="text-muted-foreground">None</span>}</TableCell>
                {!isOpen && (
                  <TableCell>
                    {r.finalDecision ? <DecisionBadge decision={r.finalDecision} payablePaise={r.finalPayablePaise} /> : "–"}
                    {r.overridden && <span className="block text-xs text-muted-foreground">Changed</span>}
                  </TableCell>
                )}
                {!isOpen && <TableCell className="text-sm">{r.overridden ? reasonLabel(r.overrideReason ?? "not_given") : "–"}</TableCell>}
                <TableCell className="text-right tabular-nums">{formatInr(r.costPaise)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

export default function MetricClaimsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <MetricClaimsContent searchParams={searchParams} />
    </Suspense>
  );
}

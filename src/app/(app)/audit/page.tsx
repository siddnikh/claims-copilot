import { Suspense } from "react";
import Link from "next/link";
import { DownloadIcon, ScrollTextIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PageHeader } from "@/components/app/page-header";
import { TONE_CLASS } from "@/components/app/tone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireCapability } from "@/lib/auth/dal";
import { verifyAuditChain } from "@/lib/audit";
import { auditSearch, parseAuditQuery } from "@/lib/audit-log";
import { auditActors, listAuditRows } from "@/lib/audit-store";
import { formatDate, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { auditCsvHref } from "@/api/audit";
import { EventDetails } from "./_components/details";
import { AuditFilters } from "./_components/filters";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function AuditContent({ searchParams }: { searchParams: SearchParams }) {
  await requireCapability("audit.view", "/audit");
  const query = parseAuditQuery(await searchParams);
  const [{ rows, nextCursor }, actors] = await Promise.all([listAuditRows(query), auditActors()]);
  const filtered = Boolean(query.actor || query.type || query.claim || query.from || query.to);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        description="Every automated and human event, newest first. Read-only: nothing here can be edited or deleted."
        actions={
          <Button variant="outline" size="sm" nativeButton={false} render={<a href={auditCsvHref(query)} download />}>
            <DownloadIcon aria-hidden />
            Export CSV
          </Button>
        }
      />
      <Suspense fallback={<Skeleton className="h-9 w-full max-w-xl" />}>
        <ChainStatus />
      </Suspense>
      <AuditFilters query={query} actors={actors} />

      {rows.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ScrollTextIcon />
            </EmptyMedia>
            <EmptyTitle>{filtered ? "No events match these filters" : "No events yet"}</EmptyTitle>
            <EmptyDescription>{filtered ? "Widen the date range or clear a filter." : "Events appear here as claims are received, read, decided and sent to the core system."}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-36">Time (IST)</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Event</TableHead>
                <TableHead>Claim</TableHead>
                <TableHead className="w-20 text-right">
                  <span className="sr-only">Details</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="tabular-nums">
                    <span className="block">{formatDate(r.createdAt)}</span>
                    <span className="text-xs text-muted-foreground">{formatTime(r.createdAt)}</span>
                  </TableCell>
                  <TableCell>
                    <span className={cn(!r.actor.startsWith("officer:") && "text-muted-foreground")}>{r.actorName}</span>
                  </TableCell>
                  <TableCell className="max-w-xl whitespace-normal">
                    <span className="block">{r.sentence}</span>
                    <span className="font-mono text-xs text-muted-foreground">{r.type}</span>
                  </TableCell>
                  <TableCell>
                    {r.claimId ? (
                      <Link className="text-primary hover:underline" href={`/claims/${encodeURIComponent(r.claimId)}?tab=history`}>
                        {r.claimRef ?? r.claimId}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <EventDetails payload={r.payload} seq={r.seq} hash={r.hash} type={r.type} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground tabular-nums">
              Showing #{rows[0].seq} to #{rows[rows.length - 1].seq}
            </span>
            <div className="flex gap-2">
              {query.cursor && (
                <Button variant="outline" size="sm" nativeButton={false} render={<Link href={`/audit?${auditSearch({ ...query, cursor: undefined })}`} />}>
                  Newest
                </Button>
              )}
              {nextCursor && (
                <Button variant="outline" size="sm" nativeButton={false} render={<Link href={`/audit?${auditSearch({ ...query, cursor: nextCursor })}`} />}>
                  Older
                </Button>
              )}
            </div>
          </nav>
        </>
      )}
    </div>
  );
}

// Walks the whole hash chain on each visit; at pilot volumes this is well under a second.
async function ChainStatus() {
  const report = await verifyAuditChain();
  if (report.ok) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="outline" className={TONE_CLASS.success}>
          <ShieldCheckIcon aria-hidden />
          Chain verified
        </Badge>
        <span className="text-muted-foreground tabular-nums">
          All {report.rows} events link to the one before and match their hash{report.head ? `. Latest #${report.head.seq}, hash ${report.head.hash.slice(0, 12)}…` : "."}
        </span>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1 rounded-md border border-destructive/50 p-3 text-sm">
      <p className="flex items-center gap-2 font-medium text-destructive">
        <ShieldAlertIcon className="size-4" aria-hidden />
        Chain check failed: {report.problems.length} {report.problems.length === 1 ? "problem" : "problems"} in {report.rows} events
      </p>
      <ul className="list-disc pl-6 text-xs text-muted-foreground">
        {report.problems.slice(0, 5).map((p) => (
          <li key={`${p.seq}-${p.problem}`} className="tabular-nums">
            #{p.seq}: {p.problem}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">Rows may have been changed outside the application. Tell your administrator; scripts/verify-audit-chain.ts gives the full report.</p>
    </div>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AuditContent searchParams={searchParams} />
    </Suspense>
  );
}

import { Suspense } from "react";
import Link from "next/link";
import { ChartColumnIcon } from "lucide-react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PageHeader } from "@/components/app/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { requireCapability } from "@/lib/auth/dal";
import { RULESETS } from "@/lib/adjudication/policies";
import { formatDate, formatDateTime, formatInr } from "@/lib/format";
import { formatHours, formatMs, formatShare, metricsSearch, parseMetricsQuery, reasonLabel, STAGES, type Metrics, type MetricsQuery } from "@/lib/metrics";
import { deciderOptions, getMetrics, officerNames, scopeQuery } from "@/lib/metrics-store";
import { SLA_DAYS } from "@/lib/sla";
import { cn } from "@/lib/utils";
import { AgeingChart } from "./_components/ageing-chart";
import { MetricsFilters } from "./_components/filters";
import { HowCalculated } from "./_components/how";
import { StageChart } from "./_components/stage-chart";
import { ClaimsLink, MetricTile } from "./_components/tile";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PLANS = RULESETS.map((r) => ({ value: r.plan, label: r.planName }));

const pct = (v: number | null, digits = 1) => (v === null ? "–" : `${v.toFixed(digits)}%`);

async function MetricsContent({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireCapability("metrics.own", "/metrics");
  const query = scopeQuery(parseMetricsQuery(await searchParams), user);
  const [{ metrics: m }, names, deciders] = await Promise.all([getMetrics(query), officerNames(), query.team ? deciderOptions() : Promise.resolve(null)]);
  const href = (metric: string) => `/metrics/claims?${metricsSearch(query, { metric })}`;
  const count = (metric: string) => m.members[metric]?.length ?? 0;
  const openTotal = m.ageing.reduce((s, a) => s + a.count, 0);
  const filterQuery: MetricsQuery = { range: query.range, from: query.from, to: query.to, officer: query.team ? query.officer : undefined, plan: query.plan };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Metrics"
        description={
          <>
            {query.team ? "Team" : "Your decisions"}, decided {formatDateTime(m.range.from)} to {formatDateTime(m.range.to)} (India time).
          </>
        }
      />
      <MetricsFilters query={filterQuery} officers={deciders} plans={PLANS} />

      {m.decided.count === 0 && openTotal === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ChartColumnIcon />
            </EmptyMedia>
            <EmptyTitle>No decisions in this period yet</EmptyTitle>
            <EmptyDescription>Metrics fill in as officers decide claims. Try a longer range or clear the filters.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <Tiles m={m} href={href} count={count} />
          <div className="grid gap-4 lg:grid-cols-2">
            <AgeingCard m={m} href={href} openTotal={openTotal} />
            <StagesCard m={m} href={href} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <AgreementCard m={m} href={href} count={count} />
            <ReasonsCard m={m} href={href} />
          </div>
          <OfficersCard m={m} href={href} team={query.team} names={names} />
          <StepsCard m={m} href={href} />
          <p className="text-xs text-muted-foreground">
            Shadow comparison: not available yet. It needs each officer&apos;s decision imported from the core system for the shadow-mode weeks.
          </p>
        </>
      )}
    </div>
  );
}

function Tiles({ m, href, count }: { m: Metrics; href: (k: string) => string; count: (k: string) => number }) {
  const delta = m.decided.count - m.decided.previous;
  return (
    <section aria-label="Headline numbers" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
      <MetricTile
        title="Decided"
        value={m.decided.count}
        detail={`${delta === 0 ? "Same as" : delta > 0 ? `${delta} more than` : `${-delta} fewer than`} the previous period (${m.decided.previous})`}
        how="Claims whose officer decision was saved in the selected period. The previous period is the same length, immediately before."
        footer={<ClaimsLink href={href("decided")} count={count("decided")} />}
      />
      <MetricTile
        title="Turnaround"
        value={formatHours(m.turnaroundHours.median)}
        detail={`Median; p90 ${formatHours(m.turnaroundHours.p90)}`}
        how={`From the claim being received (submission, when the ${SLA_DAYS}-day clock starts) to the officer's decision being saved. p90 is the nearest-rank 90th percentile. Time to core confirmation is shown separately in Time per stage.`}
        footer={<ClaimsLink href={href("turnaround")} count={count("turnaround")} />}
      />
      <MetricTile
        title={`Within the ${SLA_DAYS}-day limit`}
        value={formatShare(m.withinLimit.share)}
        detail={m.withinLimit.over > 0 ? `${m.withinLimit.over} decided over the limit` : "None over the limit"}
        tone={m.withinLimit.over > 0 ? "destructive" : "default"}
        how={`IRDAI requires reimbursement claims to be settled within ${SLA_DAYS} days of submission. Day 1 is the day the claim was received; a claim decided on day ${SLA_DAYS + 1} or later is over the limit. Share of claims decided in the period that were within it.`}
        footer={
          <>
            <ClaimsLink href={href("within_limit")} count={count("within_limit")}>{`${count("within_limit")} within`}</ClaimsLink>
            <ClaimsLink href={href("over_limit")} count={count("over_limit")} className={count("over_limit") > 0 ? "text-destructive" : undefined}>
              {`${count("over_limit")} over`}
            </ClaimsLink>
          </>
        }
      />
      <MetricTile
        title="Officer handling time"
        value={formatHours(m.handlingHours.median)}
        detail={`Median of ${m.handlingHours.n} claims; p90 ${formatHours(m.handlingHours.p90)}`}
        how="From the first time anyone opened the claim in the workbench to the officer's decision being saved. Claims decided without an open event are left out of this number."
        footer={<ClaimsLink href={href("handling")} count={count("handling")} />}
      />
      <MetricTile
        title="Override rate"
        value={formatShare(m.override.rate)}
        detail={`${m.override.count} of ${m.decided.count} decisions changed`}
        how="Decisions where the officer's decision or payable amount differs from the copilot's proposal, divided by all decisions in the period."
        footer={<ClaimsLink href={href("overridden")} count={count("overridden")} />}
      />
      <MetricTile
        title="Model cost per claim"
        value={m.cost.perClaimPaise === null ? "–" : formatInr(m.cost.perClaimPaise)}
        detail={`${formatInr(m.cost.totalPaise)} in total at ₹${m.usdInr} per US$`}
        how={`Sum of every model call recorded for the claims decided in the period (page reading, re-reads, clause reasoning and claim chat), in US$ from token counts, converted at the configured rate of ₹${m.usdInr} per US$ (USD_INR_RATE), divided by the number of claims.`}
        footer={<ClaimsLink href={href("cost")} count={count("cost")} />}
      />
    </section>
  );
}

function AgeingCard({ m, href, openTotal }: { m: Metrics; href: (k: string) => string; openTotal: number }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>Open claims by age</CardTitle>
          <CardDescription>
            {openTotal} not yet decided, by day of the {SLA_DAYS}-day clock. As of now, whatever the period.
          </CardDescription>
        </div>
        <HowCalculated title="Open claims by age">
          Every claim without an officer decision, counted by its day on the {SLA_DAYS}-day settlement clock (day 1 is the day it was received). Click a bar to list its claims.
        </HowCalculated>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <AgeingChart data={m.ageing.map((a) => ({ ...a, href: href(`ageing:${a.key}`) }))} />
        <ul className="flex flex-wrap gap-x-4 gap-y-1">
          {m.ageing.map((a) => (
            <li key={a.key}>
              <ClaimsLink href={href(`ageing:${a.key}`)} count={a.count} className={a.key === "over" && a.count > 0 ? "text-destructive" : undefined}>
                {`${a.label}: ${a.count}`}
              </ClaimsLink>
            </li>
          ))}
        </ul>
        {m.overdueOpen.count > 0 && (
          <p className="rounded-md border border-destructive/40 p-2 text-xs text-destructive">
            {m.overdueOpen.count} open {m.overdueOpen.count === 1 ? "claim is" : "claims are"} over the limit. Estimated delay interest if paid today: {formatInr(m.overdueOpen.interestPaise)} (bank rate{" "}
            {m.bankRatePercent}% + 2% a year on the proposed payable, from intimation or receipt). The bank rate is configuration (BANK_RATE_PERCENT); confirm it with finance.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function StagesCard({ m, href }: { m: Metrics; href: (k: string) => string }) {
  const data = m.stages.map((s) => ({ ...s, label: formatDate(s.day).replace(/ \d{4}$/, ""), href: href(`day:${s.day}`) }));
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>Time per stage</CardTitle>
          <CardDescription>Average hours per stage for claims decided each day.</CardDescription>
        </div>
        <HowCalculated title="Time per stage">
          <ul className="list-disc pl-4">
            {STAGES.map((s) => (
              <li key={s.key}>
                {s.label}: {s.help.toLowerCase()}.
              </li>
            ))}
          </ul>
          A stage is averaged only over claims that have both timestamps. Click a day to list its claims.
        </HowCalculated>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No decisions in this period yet.</p>
        ) : (
          <>
            <StageChart data={data} />
            <details className="text-sm">
              <summary className="cursor-pointer text-xs text-muted-foreground">Show as a table</summary>
              <Table className="mt-2">
                <TableHeader>
                  <TableRow>
                    <TableHead>Day</TableHead>
                    <TableHead className="text-right">Claims</TableHead>
                    {STAGES.map((s) => (
                      <TableHead key={s.key} className="text-right">
                        {s.label}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.map((d) => (
                    <TableRow key={d.day}>
                      <TableCell>
                        <Link className="text-primary hover:underline" href={d.href}>
                          {formatDate(d.day)}
                        </Link>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{d.claims}</TableCell>
                      {STAGES.map((s) => (
                        <TableCell key={s.key} className="text-right tabular-nums">
                          {formatHours(d[s.key])}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, detail, link }: { label: string; value: string; detail?: string; link?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-lg font-semibold tabular-nums">{value}</span>
      {detail && <span className="text-xs text-muted-foreground tabular-nums">{detail}</span>}
      {link}
    </div>
  );
}

function AgreementCard({ m, href, count }: { m: Metrics; href: (k: string) => string; count: (k: string) => number }) {
  const a = m.agreement;
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>Copilot vs officer</CardTitle>
          <CardDescription>{a.compared} decided claims with a copilot proposal.</CardDescription>
        </div>
        <HowCalculated title="Copilot vs officer">
          Agreement: the officer&apos;s decision (approve, partial, reject, query) equals the copilot&apos;s. Exact match: the payable amounts are equal to the paisa. Differences are the absolute gap between the two
          payables, as rupees and as a share of the amount billed; p95 is the nearest-rank 95th percentile.
        </HowCalculated>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-4">
        <Stat label="Decision agreement" value={formatShare(a.decisionRate)} link={<ClaimsLink href={href("decision_disagree")} count={count("decision_disagree")}>{`${count("decision_disagree")} disagree`}</ClaimsLink>} />
        <Stat label="Payable exact match" value={formatShare(a.payableExactRate)} link={<ClaimsLink href={href("payable_mismatch")} count={count("payable_mismatch")}>{`${count("payable_mismatch")} differ`}</ClaimsLink>} />
        <Stat label="Mean payable difference" value={a.meanDiffPaise === null ? "–" : formatInr(a.meanDiffPaise)} detail={`${pct(a.meanDiffPctOfBilled)} of billed`} />
        <Stat label="p95 payable difference" value={a.p95DiffPaise === null ? "–" : formatInr(a.p95DiffPaise)} detail={`${pct(a.p95DiffPctOfBilled)} of billed`} />
      </CardContent>
    </Card>
  );
}

function ReasonsCard({ m, href }: { m: Metrics; href: (k: string) => string }) {
  const max = Math.max(1, ...m.overrideReasons.map((r) => r.count));
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>Override reasons</CardTitle>
          <CardDescription>The category the officer chose for each change. This drives the weekly review.</CardDescription>
        </div>
        <HowCalculated title="Override reasons">
          For every overridden claim in the period, the reason category on its latest override. Claims changed without a recorded category are shown as such.
        </HowCalculated>
      </CardHeader>
      <CardContent>
        {m.overrideReasons.length === 0 ? (
          <p className="text-sm text-muted-foreground">No overrides in this period.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {m.overrideReasons.map((r) => (
              <li key={r.reason}>
                <Link href={href(`reason:${r.reason}`)} className="group grid grid-cols-[10rem_1fr_2rem] items-center gap-3 text-sm">
                  <span className="truncate group-hover:underline">{reasonLabel(r.reason)}</span>
                  <span className="h-2.5 overflow-hidden rounded-full bg-muted">
                    <span className="block h-full rounded-full bg-chart-1" style={{ width: `${(r.count / max) * 100}%` }} />
                  </span>
                  <span className="text-right tabular-nums">{r.count}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function OfficersCard({ m, href, team, names }: { m: Metrics; href: (k: string) => string; team: boolean; names: Map<string, string> }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>{team ? "Per officer" : "Your row"}</CardTitle>
          <CardDescription>{team ? "Decisions in the period, by the officer who decided them." : "Your decisions in the period."}</CardDescription>
        </div>
        <HowCalculated title="Per officer">
          Handling time is the median from first open to decision. Override rate is the share of the officer&apos;s decisions that changed the copilot&apos;s decision or amount.
          {team && " Planted test claims carry a deliberate error; one counts as caught when the officer changed the copilot's answer."}
        </HowCalculated>
      </CardHeader>
      <CardContent>
        {m.officers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No decisions in this period yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Officer</TableHead>
                <TableHead className="text-right">Decided</TableHead>
                <TableHead className="text-right">Median handling</TableHead>
                <TableHead className="text-right">Override rate</TableHead>
                {team && <TableHead className="text-right">Planted caught / seeded</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {m.officers.map((o) => (
                <TableRow key={o.officerId}>
                  <TableCell>
                    {team ? (
                      <Link className="text-primary hover:underline" href={href(`officer:${o.officerId}`)}>
                        {names.get(o.officerId) ?? "Unknown officer"}
                      </Link>
                    ) : (
                      (names.get(o.officerId) ?? "You")
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{o.decided}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatHours(o.handlingMedianHours)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatShare(o.overrideRate)}</TableCell>
                  {team && (
                    <TableCell className={cn("text-right tabular-nums", o.plantedSeeded > o.plantedCaught && "text-warning")}>
                      {o.plantedSeeded === 0 ? "–" : `${o.plantedCaught} / ${o.plantedSeeded}`}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function StepsCard({ m, href }: { m: Metrics; href: (k: string) => string }) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>Model latency and cost per step</CardTitle>
          <CardDescription>Every model call made in the period on the claims in scope.</CardDescription>
        </div>
        <HowCalculated title="Latency per step">
          From the LlmCall log: one row per pipeline step (page reading, re-reads, clause reasoning, officer chat). Latency is wall-clock time per call, retries included; p95 is the nearest-rank 95th
          percentile. Cost is converted at ₹{m.usdInr} per US$.
        </HowCalculated>
      </CardHeader>
      <CardContent>
        {m.steps.length === 0 ? (
          <p className="text-sm text-muted-foreground">No model calls in this period.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Step</TableHead>
                <TableHead className="text-right">Calls</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Median</TableHead>
                <TableHead className="text-right">p95</TableHead>
                <TableHead className="text-right">Cost</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {m.steps.map((s) => (
                <TableRow key={s.step}>
                  <TableCell>
                    <Link className="font-mono text-xs text-primary hover:underline" href={href(`step:${s.step}`)}>
                      {s.step}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{s.calls}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", s.failed > 0 && "text-destructive")}>{s.failed}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMs(s.medianMs)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatMs(s.p95Ms)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatInr(Math.round(s.costUsd * m.usdInr * 100))}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function MetricsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <MetricsContent searchParams={searchParams} />
    </Suspense>
  );
}

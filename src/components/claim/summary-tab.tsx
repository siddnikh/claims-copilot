"use client";

import { CheckCircle2Icon, CircleIcon, InfoIcon } from "lucide-react";
import { DecisionBadge } from "@/components/app/decision-badge";
import { ConfidenceBand } from "@/components/app/confidence-band";
import { useClaimView } from "@/components/claim/claim-context";
import { PageChip, SourcedAmount, SourcedValue } from "@/components/claim/sourced";
import { PayableWaterfall } from "@/components/claim/waterfall";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CheckItem } from "@/lib/claims/provenance";

export function CheckList() {
  const view = useClaimView();
  const { data, openedChecks } = view;
  if (!data.checks.length) return null;
  const open = (item: CheckItem) => {
    view.markCheck(item.id);
    if ("pageId" in item.target) view.selectPage(item.target.pageId);
    else if ("line" in item.target) {
      const line = data.lines.find((l) => l.position === (item.target as { line: number }).line);
      if (line?.pageId) view.selectPage(line.pageId, { kind: "line", position: line.position });
      view.showLines([line?.position ?? 0], `Line ${line?.position}`);
    } else view.setTab(item.target.tab);
  };
  const remaining = data.checks.filter((c) => !openedChecks.has(c.id)).length;
  return (
    <section aria-labelledby="checks-title" className="flex flex-col gap-1.5 rounded-lg border border-warning/40 p-3">
      <h3 id="checks-title" className="text-sm font-medium">
        Check before approving <span className="font-normal text-muted-foreground">({remaining ? `${remaining} of ${data.checks.length} still to open` : "all opened"})</span>
      </h3>
      <ul className="flex flex-col gap-1">
        {data.checks.map((c) => {
          const done = openedChecks.has(c.id);
          return (
            <li key={c.id}>
              <button type="button" onClick={() => open(c)} className="flex w-full items-start gap-2 rounded px-1 py-0.5 text-left text-sm hover:bg-muted">
                {done ? <CheckCircle2Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-success" /> : <CircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />}
                <span className={cn(done && "text-muted-foreground")}>{c.text}</span>
                <span className="sr-only">{done ? "(opened)" : "(not opened yet)"}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// Legal review F11 and docs/legal/ai-disclaimer.md: on every proposed decision.
export function AiDisclaimer() {
  const { data } = useClaimView();
  const adj = data.adjudication;
  return (
    <p className="flex gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
      <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>
        <span className="font-medium text-foreground">
          Proposed by Claims Copilot (engine {adj?.engineVersion}, ruleset {adj?.rulesetVersion}).
        </span>{" "}
        Amounts are calculated by fixed rules from the policy wording; document fields were read by an AI model and may contain errors. Check source pages before approving. This is not a
        decision until you approve it. Rejections need Claims Review Committee approval.
      </span>
    </p>
  );
}

function ProposalCard() {
  const { data } = useClaimView();
  const adj = data.adjudication;
  if (!adj) return null;
  const rejection = adj.decision === "reject";
  return (
    <section aria-labelledby="proposal-title" className="flex flex-col gap-2 rounded-lg border p-3">
      <h3 id="proposal-title" className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Copilot proposes</span>
        {rejection ? (
          <span className="font-medium text-destructive">Proposed rejection: needs Claims Review Committee approval</span>
        ) : (
          <DecisionBadge decision={adj.decision} help />
        )}
        {adj.decision !== "query" && adj.decision !== "reject" && (
          <span className="font-semibold">
            <SourcedAmount paise={adj.payablePaise} source={{ lines: data.lines.map((l) => l.position), label: "All lines" }} /> of{" "}
            <SourcedAmount paise={adj.billedPaise} source={{ lines: data.lines.map((l) => l.position), label: "All lines" }} />
          </span>
        )}
      </h3>
      {data.proposal && <p className="text-sm leading-relaxed">{data.proposal}</p>}
      <AiDisclaimer />
    </section>
  );
}

function KeyFacts() {
  const view = useClaimView();
  const { data } = view;
  const pageOf = (id: string | null) => data.pages.find((p) => p.id === id);
  const room = data.lines.find((l) => l.category === "room_rent" || l.category === "icu");
  return (
    <section aria-labelledby="facts-title" className="flex flex-col gap-2">
      <h3 id="facts-title" className="text-sm font-medium">
        Key facts
      </h3>
      <dl className="grid grid-cols-[minmax(7rem,auto)_1fr_auto] items-baseline gap-x-3 gap-y-1.5 text-sm">
        {data.fields.map((f) => {
          const page = pageOf(f.pageId);
          return (
            <div key={f.name} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="min-w-0 break-words">
                {f.value ? (
                  <SourcedValue source={f.pageId ? { pageId: f.pageId, highlight: { kind: "field", name: f.name } } : null}>{f.display}</SourcedValue>
                ) : (
                  <span className="text-muted-foreground">Not found on any page</span>
                )}
              </dd>
              <dd className="flex items-center justify-end gap-2">
                {page && <ConfidenceBand confidence={page.confidence} handwritten={page.handwritten} language={page.language} ruleFlagged={page.ruleFlagged} />}
                {f.pageId && <PageChip pageId={f.pageId} highlight={{ kind: "field", name: f.name }} />}
              </dd>
            </div>
          );
        })}
        {room && (
          <div className="contents">
            <dt className="text-muted-foreground">Room rate per day</dt>
            <dd>
              {room.ratePaise != null ? (
                <SourcedAmount paise={room.ratePaise} source={room.pageId ? { pageId: room.pageId, highlight: { kind: "line", position: room.position } } : null} />
              ) : (
                <span className="text-muted-foreground">Not printed</span>
              )}
              {room.quantity != null && <span className="text-muted-foreground"> × {room.quantity} days</span>}
            </dd>
            <dd className="flex justify-end">{room.pageId && <PageChip pageId={room.pageId} highlight={{ kind: "line", position: room.position }} />}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}

function PolicySnapshot() {
  const { data } = useClaimView();
  const m = data.member;
  if (!m) {
    return <p className="text-sm text-muted-foreground">The member record could not be fetched from the core system, so plan limits are not shown.</p>;
  }
  return (
    <section aria-labelledby="policy-title" className="flex flex-col gap-2">
      <h3 id="policy-title" className="text-sm font-medium">
        Policy from the core system
      </h3>
      <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">Plan</dt>
        <dd>
          <SourcedValue source={{ member: true, label: "Plan" }}>{data.policy?.planName ?? m.plan}</SourcedValue> · {m.policyNumber}
        </dd>
        <dt className="text-muted-foreground">Sum insured</dt>
        <dd>
          <SourcedAmount paise={m.sumInsuredPaise} source={{ member: true, label: "Sum insured" }} />
        </dd>
        <dt className="text-muted-foreground">Member</dt>
        <dd>
          <SourcedValue source={{ member: true, label: "Member record" }}>
            {m.memberName}, born {formatDate(m.dateOfBirth)}, {m.gender}
          </SourcedValue>
        </dd>
        <dt className="text-muted-foreground">First policy start</dt>
        <dd>
          <SourcedValue source={{ member: true, label: "First policy start date" }}>{formatDate(m.firstPolicyStartDate)}</SourcedValue>
          {data.policy?.daysSinceStart != null && <span className="text-muted-foreground"> · {data.policy.daysSinceStart} days before admission</span>}
        </dd>
        <dt className="text-muted-foreground">Co-pay</dt>
        <dd>{data.policy?.copay}</dd>
      </dl>
    </section>
  );
}

export function SummaryTab() {
  return (
    <div className="flex flex-col gap-5">
      <CheckList />
      <ProposalCard />
      <PayableWaterfall />
      <KeyFacts />
      <PolicySnapshot />
    </div>
  );
}

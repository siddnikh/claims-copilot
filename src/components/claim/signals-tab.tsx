"use client";

import Link from "next/link";
import { AlertTriangleIcon, InfoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useClaimView } from "@/components/claim/claim-context";
import { NoteDialog } from "@/components/claim/note-dialog";
import { Amount, PageChip, SourcedAmount } from "@/components/claim/sourced";
import { SIGNAL_SEVERITY_LABEL } from "@/lib/claims/provenance";
import { formatDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ViewSignal } from "@/components/claim/types";

function Evidence({ signal }: { signal: ViewSignal }) {
  const { data } = useClaimView();
  const v = signal.view;
  switch (v.kind) {
    case "total_mismatch":
      return (
        <div className="flex flex-col gap-1.5">
          <p className="tabular-nums">
            Printed <SourcedAmount paise={v.printedPaise} source={v.pageIds[0] ? { pageId: v.pageIds[0] } : null} /> vs lines{" "}
            <SourcedAmount paise={v.linesPaise} source={{ lines: data.lines.filter((l) => l.pageId && v.pageIds.includes(l.pageId)).map((l) => l.position), label: "Lines on this bill" }} />, difference <Amount paise={v.differencePaise} className="font-medium" />
            {v.bill && <span className="text-muted-foreground"> · bill {v.bill}</span>}
          </p>
          <span className="flex flex-wrap gap-1">{v.pageIds.map((id) => <PageChip key={id} pageId={id} />)}</span>
        </div>
      );
    case "dates":
      if (v.check === "discharge_before_admission") {
        return (
          <table className="text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="pr-3 text-left font-normal">Source</th>
                <th className="pr-3 text-left font-normal">Admission</th>
                <th className="text-left font-normal">Discharge</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {v.rows.map((r, i) => (
                <tr key={i}>
                  <td className="py-0.5 pr-3">{r.docType === "claim" ? "Claim as merged" : <PageChip pageId={r.pageId} />}</td>
                  <td className="pr-3">{formatDate(r.admission)}</td>
                  <td className="font-medium text-destructive">{formatDate(r.discharge)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        );
      }
      if (v.check === "date_in_future") {
        return (
          <ul className="text-xs">
            {v.rows.map((r, i) => (
              <li key={i} className="flex items-center gap-2">
                {r.docType === "claim" ? "Claim as merged" : <PageChip pageId={r.pageId} />} {r.field} date {formatDate(r.date)}, after today ({formatDate(v.today)})
              </li>
            ))}
          </ul>
        );
      }
      return (
        <ul className="text-xs">
          {v.rows.map((r, i) => (
            <li key={i} className="flex items-center gap-2">
              <PageChip pageId={r.pageId} /> bill dated {formatDate(r.billDate)}, before admission on {formatDate(v.admission)}
            </li>
          ))}
        </ul>
      );
    case "stay_days":
      return (
        <p className="text-xs tabular-nums">
          Stay {formatDate(v.admission)} to {formatDate(v.discharge)} is {v.stayNights} nights; room rent is billed for {v.billedRoomDays} days.
        </p>
      );
    case "identity":
      return (
        <table className="text-xs">
          <tbody>
            {v.reference && (
              <tr>
                <td className="py-0.5 pr-3 text-muted-foreground">Member record</td>
                <td>{v.reference}</td>
              </tr>
            )}
            {v.rows.map((r, i) => (
              <tr key={i}>
                <td className="py-0.5 pr-3">
                  <PageChip pageId={r.pageId} />
                </td>
                <td>{r.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "duplicate_page":
      return (
        <p className="flex flex-wrap items-center gap-1.5 text-xs">
          <PageChip pageId={v.pageId} /> repeats <PageChip pageId={v.duplicateOfPageId} />
          {v.billNumber && <span className="text-muted-foreground">bill {v.billNumber}</span>}; its lines are counted once.
        </p>
      );
    case "altered_copy":
      return (
        <div className="flex flex-col gap-1 text-xs">
          <p>
            Bill {v.billNumber}: &ldquo;{v.description}&rdquo; is <span className="tabular-nums">{v.amountsPaise.map((p, i) => <Amount key={i} paise={p} className="mr-1" />)}</span> on different copies.
          </p>
          <span className="flex flex-wrap gap-1">{v.pageIds.map((id) => <PageChip key={id} pageId={id} />)}</span>
        </div>
      );
    case "cross_claim":
      return (
        <p className="text-xs">
          Same {v.billNumber ? `bill number (${v.billNumber})` : "hospital, total and dates"} as{" "}
          {v.otherClaimId ? (
            <Link href={`/claims/${v.otherClaimId}`} className="font-medium text-primary underline underline-offset-2">
              {v.otherExternalId ?? "another claim"}
            </Link>
          ) : (
            (v.otherExternalId ?? "another claim")
          )}
          {v.hospital && ` at ${v.hospital}`}
          {v.totalBilledPaise != null && (
            <>
              , billed <Amount paise={v.totalBilledPaise} />
            </>
          )}
          .
        </p>
      );
    case "pages":
      return <span className="flex flex-wrap gap-1">{v.pageIds.map((id) => <PageChip key={id} pageId={id} />)}</span>;
    case "page_quotes":
      return (
        <ul className="flex flex-col gap-1 text-xs">
          {v.rows.map((r, i) => (
            <li key={i} className="flex items-start gap-2">
              <PageChip pageId={r.pageId} />
              <q className="font-mono">{r.text}</q>
            </li>
          ))}
        </ul>
      );
    case "generic":
      return (
        <div className="flex flex-col gap-1 text-xs">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3">
            {v.entries.map((e) => (
              <div key={e.key} className="contents">
                <dt className="text-muted-foreground">{e.key}</dt>
                <dd className="break-words">{e.value}</dd>
              </div>
            ))}
          </dl>
          <span className="flex flex-wrap gap-1">{v.pageIds.map((id) => <PageChip key={id} pageId={id} />)}</span>
        </div>
      );
  }
}

function SignalCard({ signal }: { signal: ViewSignal }) {
  const { data } = useClaimView();
  const high = signal.severity !== "low";
  const canAct = data.viewer.canDecide && high;
  return (
    <article className={cn("flex flex-col gap-2 rounded-lg border p-3", high ? "border-warning/50" : "border-border")}>
      <header className="flex items-start gap-2">
        {high ? <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" /> : <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-sm font-medium">{signal.headline}</h3>
          <p className="text-xs text-muted-foreground">
            {SIGNAL_SEVERITY_LABEL[signal.severity] ?? signal.severity}
            {high && signal.clause && ` · held for review under clause ${signal.clause} (internal; never quoted to the member)`}
          </p>
        </div>
      </header>
      <div className="text-sm">
        <Evidence signal={signal} />
      </div>
      {signal.review ? (
        <p className="text-xs text-muted-foreground">
          {signal.review.verdict === "refer_siu" ? "Referred to the investigation unit (SIU)" : "Recorded as not a concern"} by {signal.review.by}, {formatDateTime(signal.review.at)}
          {signal.review.note && `: "${signal.review.note}"`}
        </p>
      ) : (
        canAct && (
          <div className="flex flex-wrap gap-2">
            <NoteDialog
              claimId={data.claim.id}
              trigger={<Button size="xs" variant="outline" />}
              triggerLabel="Refer to SIU"
              title="Refer to the investigation unit"
              description="A signal is a red flag for review, not a finding of fraud. Say what you saw; the claim stays with you."
              placeholder="What makes this worth investigating?"
              submitLabel="Refer to SIU"
              build={(note) => ({ action: "signal_review", signalId: signal.id, verdict: "refer_siu", note })}
            />
            <NoteDialog
              claimId={data.claim.id}
              trigger={<Button size="xs" variant="ghost" />}
              triggerLabel="Not a concern: explain"
              title="Not a concern"
              description="Your explanation is the false-alarm feedback used to tune these checks."
              placeholder="e.g. The hospital's printed total includes a deposit shown on page 3."
              submitLabel="Save"
              build={(note) => ({ action: "signal_review", signalId: signal.id, verdict: "dismissed", note })}
            />
          </div>
        )
      )}
    </article>
  );
}

export function SignalsTab() {
  const { data } = useClaimView();
  if (!data.signals.length) {
    return (
      <p className="rounded-lg border p-3 text-sm text-muted-foreground">
        No signals needing review. Checked: repeated bills (this claim and others), impossible dates, totals against lines, and name, age and gender across documents.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        Document consistency signals are red-flag indicators for an officer to review. They are not findings of fraud and are never shown to the member.
      </p>
      {data.signals.map((s) => (
        <SignalCard key={s.id} signal={s} />
      ))}
    </div>
  );
}


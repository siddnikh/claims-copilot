"use client";

import { AlertTriangleIcon } from "lucide-react";
import { useClaimView } from "@/components/claim/claim-context";
import { ClauseChip, SourcedAmount, type Source } from "@/components/claim/sourced";
import { formatDateTime } from "@/lib/format";
import type { WaterfallRow } from "@/lib/claims/provenance";

// The trust device (UX spec 3.3.4): billed, each deduction with its clause, payable. Always sums exactly.
export function PayableWaterfall() {
  const view = useClaimView();
  const { data } = view;
  const w = data.waterfall;
  const adj = data.adjudication;
  if (!w || !adj) return null;

  const rowSource = (r: WaterfallRow, before: number): Source => {
    if (r.kind === "billed") return { lines: r.linePositions, label: "All billed lines" };
    if (r.kind === "duplicates") return { lines: r.linePositions, label: "Repeated bill lines" };
    if (r.kind === "deduction") {
      if (r.linePositions.length) return { lines: r.linePositions, label: r.label };
      return { step: { label: r.label, deltaPaise: r.deltaPaise, runningPaise: r.runningPaise, beforePaise: before } };
    }
    return null;
  };

  // Running total before each row, so a claim-level step's popover can show "before − cut = after".
  const before = w.rows.map((_, i) => {
    const prev = w.rows.slice(0, i).filter((r) => r.kind === "deduction").at(-1);
    return prev && prev.kind === "deduction" ? prev.runningPaise : adj.billedPaise;
  });
  return (
    <section aria-labelledby="waterfall-title" className="flex flex-col gap-2">
      <h3 id="waterfall-title" className="text-sm font-medium">
        How the payable is calculated
      </h3>
      {w.status !== "ok" && (
        <p role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive">
          <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {w.status === "broken" ? "These rows do not add up; report this claim. " : ""}
            {w.problem}
          </span>
        </p>
      )}
      <table className="w-full text-sm">
        <tbody>
          {w.rows.map((r, i) => {
            const total = r.kind === "payable";
            return (
              <tr key={i} className={total ? "border-t font-semibold" : "border-b border-dashed last:border-0"}>
                <td className="py-1.5 pr-2 align-top">
                  {r.kind === "duplicates" || r.kind === "billed" ? (
                    r.label
                  ) : r.kind === "deduction" ? (
                    <span className="flex flex-wrap items-center gap-1.5">
                      {r.label}
                      {r.linePositions.length > 0 && <span className="text-xs text-muted-foreground">({r.linePositions.length} {r.linePositions.length === 1 ? "line" : "lines"})</span>}
                    </span>
                  ) : (
                    "Payable"
                  )}
                </td>
                <td className="w-16 py-1.5 align-top">
                  <span className="flex flex-wrap gap-1">{r.kind === "deduction" && r.clauses.map((c) => <ClauseChip key={c} clause={c} />)}</span>
                </td>
                <td className="w-28 py-1.5 text-right align-top tabular-nums">
                  {r.kind === "billed" && <SourcedAmount paise={r.amountPaise} source={rowSource(r, before[i])} />}
                  {r.kind === "duplicates" && (
                    <span className="text-muted-foreground">
                      <SourcedAmount paise={0} source={rowSource(r, before[i])} /> counted once
                    </span>
                  )}
                  {r.kind === "deduction" && <SourcedAmount paise={r.deltaPaise} delta source={rowSource(r, before[i])} />}
                  {r.kind === "payable" && (
                    <SourcedAmount
                      paise={r.amountPaise}
                      source={{ step: { label: "Billed less every deduction above", beforePaise: adj.billedPaise, deltaPaise: r.amountPaise - adj.billedPaise, runningPaise: r.amountPaise } }}
                      className="font-semibold"
                    />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        Computed by rules engine {adj.engineVersion}, ruleset {adj.rulesetVersion} at {formatDateTime(adj.createdAt)}. The same inputs always give the same result.
        {adj.versions > 1 && (
          <>
            {" "}
            <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => view.setTab("history")}>
              Earlier versions ({adj.versions - 1})
            </button>
          </>
        )}
      </p>
    </section>
  );
}

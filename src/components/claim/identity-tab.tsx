"use client";

import { CheckIcon, XIcon } from "lucide-react";
import { useClaimView } from "@/components/claim/claim-context";
import { PageChip, SourcedValue } from "@/components/claim/sourced";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CellResult } from "@/lib/claims/provenance";

function Cell({ cell }: { cell: CellResult }) {
  if (!cell.value) return <td className="px-2 py-1.5 text-muted-foreground">·</td>;
  return (
    <td className={cn("px-2 py-1.5", cell.match === "mismatch" && "font-medium text-destructive")}>
      <span className="inline-flex items-center gap-1">
        {cell.match === "match" && <CheckIcon aria-label="matches the member record" className="size-3.5 text-success" />}
        {cell.match === "mismatch" && <XIcon aria-label="differs from the member record" className="size-3.5" />}
        {cell.value}
      </span>
    </td>
  );
}

// Identity verification as visible work (UX spec 3.3.7): every document's patient details against the core record.
export function IdentityTab() {
  const { data } = useClaimView();
  const m = data.member;
  return (
    <div className="flex flex-col gap-3">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr className="border-b">
            <th className="px-2 py-1.5 text-left font-normal">Source</th>
            <th className="px-2 py-1.5 text-left font-normal">Name</th>
            <th className="px-2 py-1.5 text-left font-normal">Age</th>
            <th className="px-2 py-1.5 text-left font-normal">Gender</th>
            <th className="px-2 py-1.5 text-left font-normal">Policy no.</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-b bg-muted/40">
            <td className="px-2 py-1.5 font-medium">Core member record</td>
            {m ? (
              <>
                <td className="px-2 py-1.5">
                  <SourcedValue source={{ member: true, label: "Member name" }}>{m.memberName}</SourcedValue>
                </td>
                <td className="px-2 py-1.5 tabular-nums">
                  DOB {formatDate(m.dateOfBirth)} ({m.age})
                </td>
                <td className="px-2 py-1.5">{m.gender}</td>
                <td className="px-2 py-1.5 font-mono text-xs">{m.policyNumber}</td>
              </>
            ) : (
              <td colSpan={4} className="px-2 py-1.5 text-muted-foreground">
                Not available from the core system
              </td>
            )}
          </tr>
          {data.identity.rows.map((r) => (
            <tr key={r.pageId} className="border-b last:border-0">
              <td className="px-2 py-1.5">
                <PageChip pageId={r.pageId} />
              </td>
              <Cell cell={r.name} />
              <Cell cell={r.age} />
              <Cell cell={r.gender} />
              <Cell cell={r.policyNumber} />
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">Matching ignores honorifics (Smt., Shri) and accepts initials, and ages within one year of the date of birth at admission.</p>
      {data.identity.kycNeeded && <p className="text-sm text-warning">Payout is ₹1 lakh or more: KYC documents are required.</p>}
    </div>
  );
}

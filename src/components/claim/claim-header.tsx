"use client";

import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { SlaChip } from "@/components/app/sla-chip";
import { StatusChip } from "@/components/app/status-chip";
import { useClaimView } from "@/components/claim/claim-context";
import { SourcedAmount, SourcedValue } from "@/components/claim/sourced";

export function ClaimHeader() {
  const { data } = useClaimView();
  const c = data.claim;
  const m = data.member;
  const hospital = data.fields.find((f) => f.name === "hospital");
  const admission = data.fields.find((f) => f.name === "admissionDate");
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b pb-3">
      <Link href="/claims" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground" aria-label="Back to the queue">
        <ArrowLeftIcon className="size-4" />
      </Link>
      <h1 className="font-mono text-lg font-semibold tracking-tight">{c.externalId}</h1>
      {c.patientLine && <span className="text-sm font-medium">{c.patientLine}</span>}
      {m && (
        <span className="text-sm text-muted-foreground">
          <SourcedValue source={{ member: true, label: "Plan" }}>{data.policy?.planName ?? m.plan}</SourcedValue>, SI{" "}
          <SourcedAmount paise={m.sumInsuredPaise} source={{ member: true, label: "Sum insured" }} />
        </span>
      )}
      {hospital?.value && (
        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <SourcedValue source={hospital.pageId ? { pageId: hospital.pageId, highlight: { kind: "field", name: "hospital" } } : null}>{hospital.value}</SourcedValue>
          <Badge variant="outline" className="text-[0.65rem]">
            {c.network ? "Network" : "Non-network"}
          </Badge>
        </span>
      )}
      {c.stay && (
        <span className="text-sm text-muted-foreground tabular-nums">
          <SourcedValue source={admission?.pageId ? { pageId: admission.pageId, highlight: { kind: "field", name: "admissionDate" } } : null}>{c.stay}</SourcedValue>
        </span>
      )}
      <span className="ml-auto flex flex-wrap items-center gap-3">
        {data.referrals.map((r) => (
          <Badge key={r.kind + r.at} variant="outline" title={`${r.by}: ${r.note ?? ""}`}>
            {r.label}
          </Badge>
        ))}
        <SlaChip receivedAt={c.receivedAt} />
        <span className="text-xs text-muted-foreground">{c.assignee ? `Assigned to ${c.assignee}` : "Unassigned"}</span>
        <StatusChip chip={data.chip} />
      </span>
    </header>
  );
}

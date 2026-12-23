"use client";

import { useEffect, useState, type Ref } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { DECISION_LABEL } from "@/components/app/decision-badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DECIDED_RANGE_LABEL,
  DECIDED_RANGES,
  DECISIONS,
  FRAUD_LABEL,
  FRAUD_TYPES,
  hasFilters,
  PLAN_LABEL,
  PLANS,
  QUEUE_SORTS,
  SORT_LABEL,
  STATUS_FILTER_LABEL,
  STATUS_FILTERS,
  type QueueFilters,
  type QueueParams,
} from "@/lib/claims/queue-params";
import type { Assignee } from "@/lib/claims/queue";
import { cn } from "@/lib/utils";

const ANY = "__any";

type Option = { value: string; label: string };

function FilterSelect({
  label,
  value,
  options,
  onChange,
  triggerRef,
  anyLabel = "Any",
}: {
  label: string;
  value: string | undefined;
  options: Option[];
  onChange: (value: string | undefined) => void;
  triggerRef?: Ref<HTMLButtonElement>;
  anyLabel?: string;
}) {
  const items = [{ value: ANY, label: `${label}: ${anyLabel}` }, ...options.map((o) => ({ value: o.value, label: `${label}: ${o.label}` }))];
  return (
    <Select items={items} value={value ?? ANY} onValueChange={(v) => onChange(!v || v === ANY ? undefined : String(v))}>
      <SelectTrigger ref={triggerRef} size="sm" aria-label={label} className={cn(value && "border-primary/50 text-foreground")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} align="start">
        {items.map((i) => (
          <SelectItem key={i.value} value={i.value}>
            {i.value === ANY ? anyLabel : i.label.slice(label.length + 2)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function QueueFiltersBar({
  params,
  assignees,
  showAssignee,
  onChange,
  searchRef,
  firstFilterRef,
}: {
  params: QueueParams;
  assignees: Assignee[];
  showAssignee: boolean;
  onChange: (next: QueueParams) => void;
  searchRef: Ref<HTMLInputElement>;
  firstFilterRef: Ref<HTMLButtonElement>;
}) {
  const f = params.filters;
  const [q, setQ] = useState(f.q ?? "");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- keep the box in step when the URL changes elsewhere (top-bar search, back button)
    setQ(f.q ?? "");
  }, [f.q]);

  const set = (patch: Partial<QueueFilters>) => {
    const filters = { ...f, ...patch };
    for (const k of Object.keys(filters) as (keyof QueueFilters)[]) if (filters[k] === undefined) delete filters[k];
    onChange({ ...params, filters });
  };

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filters">
      <form
        role="search"
        className="relative"
        onSubmit={(e) => {
          e.preventDefault();
          set({ q: q.trim() || undefined });
        }}
      >
        <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <label htmlFor="queue-search" className="sr-only">
          Search by claim id or patient name
        </label>
        <input
          id="queue-search"
          ref={searchRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onBlur={() => q.trim() !== (f.q ?? "") && set({ q: q.trim() || undefined })}
          onKeyDown={(e) => {
            if (e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
          placeholder="Claim id or patient"
          autoComplete="off"
          spellCheck={false}
          className="h-7 w-48 rounded-md border border-input bg-transparent pr-2 pl-7 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        />
      </form>
      <FilterSelect
        label="Status"
        value={f.status}
        triggerRef={firstFilterRef}
        options={STATUS_FILTERS.map((s) => ({ value: s, label: STATUS_FILTER_LABEL[s] }))}
        onChange={(v) => set({ status: v as QueueFilters["status"] })}
      />
      <FilterSelect
        label="Proposed"
        value={f.decision}
        options={DECISIONS.map((d) => ({ value: d, label: DECISION_LABEL[d] }))}
        onChange={(v) => set({ decision: v as QueueFilters["decision"] })}
      />
      <FilterSelect
        label="Fraud"
        value={f.fraud}
        options={FRAUD_TYPES.map((t) => ({ value: t, label: FRAUD_LABEL[t] }))}
        onChange={(v) => set({ fraud: v as QueueFilters["fraud"] })}
      />
      <FilterSelect label="Plan" value={f.plan} options={PLANS.map((p) => ({ value: p, label: PLAN_LABEL[p] }))} onChange={(v) => set({ plan: v })} />
      {showAssignee && (
        <FilterSelect
          label="Assignee"
          value={f.assignee}
          options={[{ value: "me", label: "Me" }, { value: "none", label: "Unassigned" }, ...assignees.map((a) => ({ value: a.id, label: a.name }))]}
          onChange={(v) => set({ assignee: v })}
        />
      )}
      <FilterSelect
        label="Hospital"
        value={f.network}
        options={[
          { value: "yes", label: "Network" },
          { value: "no", label: "Non-network" },
        ]}
        onChange={(v) => set({ network: v as QueueFilters["network"] })}
      />
      <FilterSelect
        label="Pages"
        value={f.hardPages ? "hard" : undefined}
        anyLabel="All"
        options={[{ value: "hard", label: "Handwritten or Hindi" }]}
        onChange={(v) => set({ hardPages: v === "hard" || undefined })}
      />
      <FilterSelect
        label="Billed"
        value={f.kyc ? "kyc" : undefined}
        options={[{ value: "kyc", label: "₹1 lakh or more (KYC)" }]}
        onChange={(v) => set({ kyc: v === "kyc" || undefined })}
      />
      {hasFilters(f) && (
        <Button size="sm" variant="ghost" onClick={() => onChange({ ...params, filters: {} })}>
          <XIcon aria-hidden />
          Clear filters
        </Button>
      )}
      <div className="ml-auto flex items-center gap-2">
        {params.tab === "decided" && (
          <Select
            items={DECIDED_RANGES.map((r) => ({ value: r, label: `Decided: ${DECIDED_RANGE_LABEL[r]}` }))}
            value={params.range}
            onValueChange={(v) => v && onChange({ ...params, range: v as QueueParams["range"] })}
          >
            <SelectTrigger size="sm" aria-label="Decided in">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false} align="end">
              {DECIDED_RANGES.map((r) => (
                <SelectItem key={r} value={r}>
                  {DECIDED_RANGE_LABEL[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Select
          items={QUEUE_SORTS.map((s) => ({ value: s, label: `Sort: ${SORT_LABEL[s]}` }))}
          value={params.sort}
          onValueChange={(v) => v && onChange({ ...params, sort: v as QueueParams["sort"] })}
        >
          <SelectTrigger size="sm" aria-label="Sort">
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} align="end">
            {QUEUE_SORTS.map((s) => (
              <SelectItem key={s} value={s}>
                {SORT_LABEL[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

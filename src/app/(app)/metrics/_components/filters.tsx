"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { metricsSearch, type MetricsQuery, type RangePreset } from "@/lib/metrics";

const RANGES: { value: RangePreset; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "custom", label: "Custom" },
];

const ALL = "all";

export function MetricsFilters({
  query,
  officers,
  plans,
  basePath = "/metrics",
  extra = {},
}: {
  query: MetricsQuery;
  officers: { id: string; name: string }[] | null;
  plans: { value: string; label: string }[];
  basePath?: string;
  extra?: Record<string, string>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [from, setFrom] = useState(query.from ?? "");
  const [to, setTo] = useState(query.to ?? "");
  const [custom, setCustom] = useState(query.range === "custom");

  const go = (next: MetricsQuery) => startTransition(() => router.replace(`${basePath}?${metricsSearch(next, extra)}`, { scroll: false }));

  const officerItems = [{ value: ALL, label: "All officers" }, ...(officers ?? []).map((o) => ({ value: o.id, label: o.name }))];
  const planItems = [{ value: ALL, label: "All plans" }, ...plans];

  return (
    <div className="flex flex-wrap items-end gap-3" aria-busy={pending}>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground" id="range-label">
          Decided in
        </span>
        <ToggleGroup
          aria-labelledby="range-label"
          variant="outline"
          size="sm"
          spacing={0}
          value={[custom ? "custom" : query.range]}
          onValueChange={(v) => {
            const next = v[0] as RangePreset | undefined;
            if (!next) return;
            if (next === "custom") return setCustom(true);
            setCustom(false);
            go({ ...query, range: next, from: undefined, to: undefined });
          }}
        >
          {RANGES.map((r) => (
            <ToggleGroupItem key={r.value} value={r.value}>
              {r.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {custom && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (from && to) go({ ...query, range: "custom", from, to });
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="metrics-from" className="text-xs text-muted-foreground">
              From
            </Label>
            <Input id="metrics-from" type="date" className="h-7 w-36" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} required />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="metrics-to" className="text-xs text-muted-foreground">
              To
            </Label>
            <Input id="metrics-to" type="date" className="h-7 w-36" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} required />
          </div>
          <Button type="submit" size="sm" disabled={!from || !to || pending}>
            Apply
          </Button>
        </form>
      )}

      {officers && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">Officer</span>
          <Select items={officerItems} value={query.officer ?? ALL} onValueChange={(v) => go({ ...query, officer: v && v !== ALL ? v : undefined })}>
            <SelectTrigger size="sm" className="min-w-40" aria-label="Officer">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {officerItems.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Plan</span>
        <Select items={planItems} value={query.plan ?? ALL} onValueChange={(v) => go({ ...query, plan: v && v !== ALL ? v : undefined })}>
          <SelectTrigger size="sm" className="min-w-36" aria-label="Plan">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {planItems.map((p) => (
              <SelectItem key={p.value} value={p.value}>
                {p.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {pending && <span className="pb-1 text-xs text-muted-foreground">Updating…</span>}
    </div>
  );
}

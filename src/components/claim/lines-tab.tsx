"use client";

import { Fragment, useState } from "react";
import { BookOpenIcon, CalculatorIcon, ScanTextIcon, ShieldCheckIcon, ThumbsDownIcon, XIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useClaimView } from "@/components/claim/claim-context";
import { Amount, ClauseChip, PageChip, SourcedAmount } from "@/components/claim/sourced";
import { cn } from "@/lib/utils";
import type { ViewLine } from "@/components/claim/types";

const DECIDED_BY: Record<string, { icon: LucideIcon; label: string }> = {
  keyword_rule: { icon: ShieldCheckIcon, label: "Rule: matched a listed item in the policy wording" },
  extraction_category: { icon: ScanTextIcon, label: "Reading model's category for the line; confirm it matches the bill" },
  clause_reasoning: { icon: BookOpenIcon, label: "Policy interpretation: the model's quote was checked word for word against the wording" },
  billing_rule: { icon: CalculatorIcon, label: "Billing arithmetic (repeated pages, totals)" },
};

const CATEGORY: Record<string, string> = {
  room_rent: "Room rent",
  icu: "ICU",
  nursing: "Nursing",
  doctor: "Doctor",
  surgeon: "Surgeon",
  anaesthetist: "Anaesthetist",
  ot: "OT",
  pharmacy: "Pharmacy",
  implant: "Implant",
  consumable: "Consumable",
  diagnostic: "Diagnostic",
  non_payable: "Non-payable",
  other: "Other",
};

type Filter = "all" | "cut" | "look";

export function LinesTab({ selected, onSelect }: { selected: number | null; onSelect: (position: number) => void }) {
  const view = useClaimView();
  const { data, lineFilter, disputed } = view;
  const [filter, setFilter] = useState<Filter>("all");

  let lines = data.lines;
  if (lineFilter) lines = lines.filter((l) => lineFilter.positions.includes(l.position));
  if (filter === "cut") lines = lines.filter((l) => l.payablePaise != null && l.payablePaise < l.billedPaise);
  if (filter === "look") lines = lines.filter((l) => l.needsLook);

  const groups = data.billedLinesByPage
    .map((g) => ({ ...g, lines: lines.filter((l) => l.pageId === g.pageId) }))
    .filter((g) => g.lines.length);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup value={[filter]} onValueChange={(v) => setFilter((v[0] as Filter) ?? "all")} size="sm" variant="outline" aria-label="Filter lines">
          <ToggleGroupItem value="all">All</ToggleGroupItem>
          <ToggleGroupItem value="cut">Only lines with a cut</ToggleGroupItem>
          <ToggleGroupItem value="look">Need a look</ToggleGroupItem>
        </ToggleGroup>
        {lineFilter && (
          <Button variant="secondary" size="xs" onClick={view.clearLineFilter}>
            Showing: {lineFilter.label}
            <XIcon data-icon="inline-end" aria-label="Clear filter" />
          </Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          <kbd className="font-mono">J</kbd>/<kbd className="font-mono">K</kbd> move, <kbd className="font-mono">Enter</kbd> open page, <kbd className="font-mono">X</kbd> I disagree
        </span>
      </div>
      {groups.length === 0 && <p className="text-sm text-muted-foreground">No lines match this filter.</p>}
      <Table className="text-[0.8rem]">
        <TableHeader>
          <TableRow>
            <TableHead className="w-8">#</TableHead>
            <TableHead>Description</TableHead>
            <TableHead className="text-right">Billed</TableHead>
            <TableHead className="text-right">Payable</TableHead>
            <TableHead className="text-right">Cut</TableHead>
            <TableHead>Clause</TableHead>
            <TableHead className="w-6" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((g) => {
            const mismatch = g.printedPaise != null && Math.abs(g.printedPaise - g.subtotalPaise) > 100;
            return (
              <Fragment key={g.pageId ?? "none"}>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableCell colSpan={7} className="py-1 text-xs">
                    <span className="flex flex-wrap items-center gap-2">
                      <PageChip pageId={g.pageId} />
                      <span>
                        Lines on this page: <SourcedAmount paise={g.subtotalPaise} source={g.pageId ? { pageId: g.pageId } : null} />
                      </span>
                      {g.printedPaise != null && (
                        <span className={cn(mismatch && "font-medium text-destructive")}>
                          Printed total: <SourcedAmount paise={g.printedPaise} source={g.pageId ? { pageId: g.pageId } : null} />
                          {mismatch && " (does not match the lines)"}
                        </span>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
                {g.lines.map((l) => (
                  <LineRow key={l.position} line={l} selected={selected === l.position} disputed={disputed.has(l.position)} onSelect={() => onSelect(l.position)} />
                ))}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function LineRow({ line: l, selected, disputed, onSelect }: { line: ViewLine; selected: boolean; disputed: boolean; onSelect: () => void }) {
  const view = useClaimView();
  const cut = l.payablePaise == null ? 0 : l.billedPaise - l.payablePaise;
  const removed = l.payablePaise === 0 && l.billedPaise > 0;
  const by = l.decidedBy ? DECIDED_BY[l.decidedBy] : null;
  return (
    <TableRow
      data-state={selected ? "selected" : undefined}
      data-line={l.position}
      onClick={() => {
        onSelect();
        if (l.pageId) view.selectPage(l.pageId, { kind: "line", position: l.position });
      }}
      className={cn("cursor-pointer align-top", disputed && "bg-warning-muted/50")}
    >
      <TableCell className="tabular-nums text-muted-foreground">{l.position}</TableCell>
      <TableCell className="max-w-64 whitespace-normal">
        <div className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1.5">
            {l.description}
            {disputed && (
              <span className="inline-flex items-center gap-0.5 text-[0.65rem] font-medium text-warning">
                <ThumbsDownIcon aria-hidden className="size-3" /> You disagree
              </span>
            )}
          </span>
          <span className="text-[0.7rem] text-muted-foreground">
            {CATEGORY[l.category] ?? l.category}
            {l.quantity != null && l.ratePaise != null && (
              <>
                {" "}
                · {l.quantity} × <Amount paise={l.ratePaise} />
              </>
            )}
          </span>
          {l.reason && <span className="text-[0.7rem] leading-snug text-muted-foreground">{l.reason}</span>}
        </div>
      </TableCell>
      <TableCell className="text-right">
        <SourcedAmount paise={l.billedPaise} source={l.pageId ? { pageId: l.pageId, highlight: { kind: "line", position: l.position } } : null} />
      </TableCell>
      <TableCell className={cn("text-right", l.payablePaise === l.billedPaise && "text-muted-foreground", cut > 0 && !removed && "font-semibold", removed && "font-semibold text-destructive")}>
        {l.payablePaise == null ? <span className="text-muted-foreground">Not computed</span> : <Amount paise={l.payablePaise} />}
      </TableCell>
      <TableCell className="text-right">{cut > 0 ? <Amount paise={-cut} /> : null}</TableCell>
      <TableCell>
        <span className="flex flex-wrap gap-1">
          {l.clauses.map((c) => (
            <ClauseChip key={c} clause={c} />
          ))}
        </span>
      </TableCell>
      <TableCell>
        {by && (
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex text-muted-foreground" aria-label={by.label} />}>
              <by.icon aria-hidden className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent className="max-w-xs">Decided by: {by.label}</TooltipContent>
          </Tooltip>
        )}
      </TableCell>
    </TableRow>
  );
}

"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useClaimView } from "@/components/claim/claim-context";
import { Amount } from "@/components/claim/sourced";
import { useSessionDraft } from "@/hooks/use-session-draft";
import { MIN_NOTE_LENGTH, OVERRIDE_REASON_CATEGORIES } from "@/lib/claims/config";
import { formatInr, parseInrInput } from "@/lib/format";
import type { DecisionRequest } from "@/api/decisions";

type Choice = "approve" | "partial" | "reject";
const CATEGORY_ITEMS = OVERRIDE_REASON_CATEGORIES.map((c) => ({ value: c.id, label: c.label }));

const groupInr = (paise: number) => formatInr(paise).replace("₹", "");

// UX spec 3.3.10 "Change…": decision, payable, difference, reason category and note (both required), disputed lines.
export function OverrideDialog({
  open,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (req: Extract<DecisionRequest, { action: "override" }>) => Promise<boolean>;
}) {
  const view = useClaimView();
  const { data } = view;
  const adj = data.adjudication!;
  const nonPayable = adj.steps.filter((s) => /non-payable/i.test(s.label)).reduce((s, st) => s + st.deltaPaise, 0);
  const prefill = (c: Choice) => (c === "approve" ? adj.billedPaise + nonPayable : c === "reject" ? 0 : adj.payablePaise);

  const initialChoice: Choice = adj.decision === "query" || adj.decision === "reject" ? "partial" : adj.decision === "approve" ? "partial" : "approve";
  const [choice, setChoice] = useState<Choice>(initialChoice);
  const [amountText, setAmountText] = useState(groupInr(prefill(initialChoice)));
  const [category, setCategory] = useState<string | null>(null);
  const [note, setNote, clearNote] = useSessionDraft(`${data.claim.id}:override-note`);
  const [lines, setLines] = useState<Set<number>>(() => new Set(view.disputed));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const payable = choice === "reject" ? 0 : parseInrInput(amountText);
  const sumInsured = data.member?.sumInsuredPaise ?? null;
  const diff = payable == null ? null : payable - adj.payablePaise;

  const pick = (c: Choice) => {
    setChoice(c);
    setAmountText(groupInr(prefill(c)));
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (payable == null) e.amount = "Type the payable in rupees, for example 24,000.";
    else if (payable > adj.billedPaise) e.amount = `Cannot be more than the billed ${formatInr(adj.billedPaise)}.`;
    else if (sumInsured != null && payable > sumInsured) e.amount = `Cannot be more than the sum insured ${formatInr(sumInsured)}.`;
    else if (choice !== "reject" && payable === 0) e.amount = "₹0 is a rejection. Choose Reject instead.";
    else if (choice === "partial" && payable === adj.billedPaise) e.amount = "Paying the full bill is an approval. Choose Approve instead.";
    if (!category) e.category = "Choose why the copilot was wrong.";
    if (note.trim().length < MIN_NOTE_LENGTH) e.note = `Write at least ${MIN_NOTE_LENGTH} characters.`;
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const save = async () => {
    if (!validate() || payable == null || !category) return;
    setSaving(true);
    const ok = await onSave({
      action: "override",
      adjudicationId: adj.id,
      decision: choice,
      payablePaise: payable,
      reasonCategory: category,
      note: note.trim(),
      disputedLines: [...lines].sort((a, b) => a - b),
    });
    setSaving(false);
    if (ok) {
      clearNote();
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Change the decision</DialogTitle>
          <DialogDescription>Your decision and note are logged and sent to the core system as its remarks.</DialogDescription>
        </DialogHeader>
        <div
          className="flex flex-col gap-4"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void save();
            }
          }}
        >
          <FieldSet>
            <FieldLegend variant="label">Decision</FieldLegend>
            <RadioGroup value={choice} onValueChange={(v) => pick(v as Choice)} className="flex gap-4">
              {(["approve", "partial", "reject"] as const).map((c) => (
                <Field key={c} orientation="horizontal" className="w-auto">
                  <RadioGroupItem value={c} id={`ov-${c}`} />
                  <FieldLabel htmlFor={`ov-${c}`} className="font-normal">
                    {c === "approve" ? "Approve" : c === "partial" ? "Partial" : "Reject"}
                  </FieldLabel>
                </Field>
              ))}
            </RadioGroup>
            {choice === "reject" && <FieldDescription>A rejection goes to a team lead for sign-off (Claims Review Committee) before it reaches the core.</FieldDescription>}
          </FieldSet>

          <Field data-invalid={errors.amount ? true : undefined}>
            <FieldLabel htmlFor="ov-amount">Payable (₹)</FieldLabel>
            <Input
              id="ov-amount"
              inputMode="decimal"
              className="tabular-nums"
              value={choice === "reject" ? "0" : amountText}
              disabled={choice === "reject"}
              onChange={(e) => setAmountText(e.target.value)}
              onBlur={() => {
                const p = parseInrInput(amountText);
                if (p != null) setAmountText(groupInr(p));
              }}
            />
            <FieldDescription className="tabular-nums">
              Copilot <Amount paise={adj.payablePaise} /> → You {payable == null ? "?" : <Amount paise={payable} />}
              {diff != null && diff !== 0 && (
                <>
                  {" "}
                  (<Amount paise={diff} delta />)
                </>
              )}
              . Billed <Amount paise={adj.billedPaise} />
              {sumInsured != null && (
                <>
                  , sum insured <Amount paise={sumInsured} />
                </>
              )}
              .
            </FieldDescription>
            {errors.amount && <FieldError>{errors.amount}</FieldError>}
          </Field>

          <Field data-invalid={errors.category ? true : undefined}>
            <FieldLabel htmlFor="ov-category">Why the copilot was wrong</FieldLabel>
            <Select items={CATEGORY_ITEMS} value={category} onValueChange={(v) => setCategory(v as string | null)}>
              <SelectTrigger id="ov-category" className="w-full">
                <SelectValue placeholder="Choose a reason" />
              </SelectTrigger>
              <SelectContent>
                {CATEGORY_ITEMS.map((c) => (
                  <SelectItem key={c.value} value={c.value}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.category && <FieldError>{errors.category}</FieldError>}
          </Field>

          <FieldSet>
            <FieldLegend variant="label">Lines you disagree with (optional)</FieldLegend>
            <ScrollArea className="h-36 rounded-md border">
              <div className="flex flex-col gap-1 p-2">
                {data.lines.map((l) => (
                  <Field key={l.position} orientation="horizontal">
                    <Checkbox
                      id={`ov-line-${l.position}`}
                      checked={lines.has(l.position)}
                      onCheckedChange={(c) =>
                        setLines((prev) => {
                          const next = new Set(prev);
                          if (c === true) next.add(l.position);
                          else next.delete(l.position);
                          return next;
                        })
                      }
                    />
                    <FieldLabel htmlFor={`ov-line-${l.position}`} className="w-full font-normal">
                      <span className="w-6 text-muted-foreground tabular-nums">{l.position}</span>
                      <span className="flex-1">{l.description}</span>
                      <Amount paise={l.billedPaise} className="text-muted-foreground" />
                    </FieldLabel>
                  </Field>
                ))}
              </div>
            </ScrollArea>
          </FieldSet>

          <Field data-invalid={errors.note ? true : undefined}>
            <FieldLabel htmlFor="ov-note">Note</FieldLabel>
            <Textarea
              id="ov-note"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What did you see that the copilot missed? This goes into the core system's remarks."
            />
            <FieldDescription>Required, at least {MIN_NOTE_LENGTH} characters.</FieldDescription>
            {errors.note && <FieldError>{errors.note}</FieldError>}
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant={choice === "reject" ? "destructive" : "default"} onClick={save} disabled={saving}>
            {saving ? "Saving…" : choice === "reject" ? "Send for rejection sign-off" : "Save decision"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

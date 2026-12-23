"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CopyIcon, DownloadIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { previewLetter } from "@/api/claim-view";
import { submitDecision } from "@/api/decisions";
import { useClaimView } from "@/components/claim/claim-context";
import { LetterPreview, copyLetter, downloadLetter } from "@/components/claim/letter-dialog";
import type { Letter } from "@/lib/letters";

// One deficiency letter listing every missing item at once (HMC para 17(c)); the claim moves to Awaiting documents.
export function QueryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const router = useRouter();
  const { data } = useClaimView();
  const suggestions = useMemo(() => {
    const items: string[] = [];
    for (const c of data.checklist) if (!c.pages.length) items.push(`${c.label} (not found in the documents received)`);
    for (const p of data.pages) if (p.status === "failed") items.push(`Page ${p.number} of ${p.filename} could not be read: please send a clearer copy`);
    if (data.identity.kycNeeded && !data.pages.some((p) => p.docType === "id" && p.status === "done")) items.push("KYC documents (photo ID and address proof) for a payout of ₹1 lakh or more");
    // Neutral document requests only: a consistency signal itself is never named to the hospital or member.
    if (data.signals.some((x) => x.type === "total_mismatch")) items.push("A corrected final bill whose total matches its itemised charges");
    if (data.signals.some((x) => x.type === "impossible_dates")) items.push("A discharge summary and final bill showing the correct admission and discharge dates");
    items.push("Indoor case papers for the full stay");
    return items;
  }, [data]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(suggestions.slice(0, Math.max(1, suggestions.length - 1))));
  const [other, setOther] = useState("");
  const [recipient, setRecipient] = useState<"hospital" | "member">("hospital");
  const [own, setOwn] = useState(false);
  const [preview, setPreview] = useState<{ letter: Letter | null; error: string | null; loading: boolean }>({ letter: null, error: null, loading: false });
  const [saving, setSaving] = useState(false);

  const items = useMemo(() => [...suggestions.filter((s) => picked.has(s)), ...(other.trim() ? [other.trim()] : [])], [suggestions, picked, other]);

  useEffect(() => {
    if (!open) return;
    if (!items.length) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      setPreview((p) => ({ ...p, loading: true }));
      previewLetter(data.claim.id, { kind: "query", recipient, items, memberOwnDocuments: own }, ctrl.signal)
        .then((r) => setPreview({ letter: r.letter, error: null, loading: false }))
        .catch((e) => {
          if ((e as Error).name !== "AbortError") setPreview({ letter: null, error: (e as Error).message, loading: false });
        });
    }, 300);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [open, items, recipient, own, data.claim.id]);

  const raise = async () => {
    setSaving(true);
    try {
      const res = await submitDecision(data.claim.id, { action: "query", recipient, items, memberOwnDocuments: own });
      toast.success(res.message);
      onOpenChange(false);
      router.refresh();
    } catch (e) {
      toast.error(`Couldn't raise the query: ${(e as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Raise a query</DialogTitle>
          <DialogDescription>Ask for everything missing in one letter. No claim may be rejected only because documents are late.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-4">
            <FieldSet>
              <FieldLegend variant="label">Send to</FieldLegend>
              <RadioGroup value={recipient} onValueChange={(v) => setRecipient(v as "hospital" | "member")}>
                <Field orientation="horizontal">
                  <RadioGroupItem value="hospital" id="q-hospital" />
                  <FieldLabel htmlFor="q-hospital" className="font-normal">
                    Hospital (ask the hospital first)
                  </FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <RadioGroupItem value="member" id="q-member" />
                  <FieldLabel htmlFor="q-member" className="font-normal">
                    Member
                  </FieldLabel>
                </Field>
              </RadioGroup>
              {recipient === "member" && (
                <Field orientation="horizontal">
                  <Checkbox id="q-own" checked={own} onCheckedChange={(c) => setOwn(c === true)} />
                  <FieldLabel htmlFor="q-own" className="font-normal">
                    These are the member&apos;s own documents (ID, KYC, bank details)
                  </FieldLabel>
                </Field>
              )}
            </FieldSet>
            <FieldSet>
              <FieldLegend variant="label">Documents to ask for</FieldLegend>
              {suggestions.map((s, i) => (
                <Field key={s} orientation="horizontal">
                  <Checkbox
                    id={`q-item-${i}`}
                    checked={picked.has(s)}
                    onCheckedChange={(c) =>
                      setPicked((prev) => {
                        const next = new Set(prev);
                        if (c === true) next.add(s);
                        else next.delete(s);
                        return next;
                      })
                    }
                  />
                  <FieldLabel htmlFor={`q-item-${i}`} className="font-normal">
                    {s}
                  </FieldLabel>
                </Field>
              ))}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="q-other">Other</Label>
                <Input id="q-other" value={other} onChange={(e) => setOther(e.target.value)} placeholder="e.g. Pharmacy bills for 13 and 14 Nov" />
              </div>
            </FieldSet>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Letter preview</span>
            {!items.length ? (
              <p className="text-sm text-muted-foreground">Tick at least one document to see the letter.</p>
            ) : preview.error ? (
              <FieldError>{preview.error}</FieldError>
            ) : preview.letter ? (
              <LetterPreview letter={preview.letter} />
            ) : (
              <Skeleton className="h-[50vh] w-full" />
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          {preview.letter && !preview.error && (
            <>
              <Button variant="outline" onClick={() => copyLetter(preview.letter!)}>
                <CopyIcon data-icon="inline-start" />
                Copy
              </Button>
              <Button variant="outline" onClick={() => downloadLetter(preview.letter!, data.claim.externalId)}>
                <DownloadIcon data-icon="inline-start" />
                Download
              </Button>
            </>
          )}
          <Button onClick={raise} disabled={saving || !items.length || !!preview.error}>
            {saving ? "Raising…" : "Raise query"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

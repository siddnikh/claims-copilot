"use client";

import { useState, type ReactElement } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { submitDecision, type DecisionRequest } from "@/api/decisions";
import { useSessionDraft } from "@/hooks/use-session-draft";
import { MIN_NOTE_LENGTH } from "@/lib/claims/config";

// A one-reason action: refer, reopen, return a sign-off, review a signal. The note is required and logged.
export function NoteDialog({
  claimId,
  trigger,
  triggerLabel,
  title,
  description,
  placeholder,
  submitLabel,
  destructive = false,
  build,
  open: controlledOpen,
  onOpenChange,
}: {
  claimId: string;
  trigger?: ReactElement;
  triggerLabel?: string;
  title: string;
  description: string;
  placeholder: string;
  submitLabel: string;
  destructive?: boolean;
  build: (note: string) => DecisionRequest;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  const [note, setNote, clearNote] = useSessionDraft(`${claimId}:${title}`);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const tooShort = note.trim().length < MIN_NOTE_LENGTH;

  const submit = async () => {
    if (tooShort) {
      setError(`Write at least ${MIN_NOTE_LENGTH} characters so the reason makes sense later.`);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await submitDecision(claimId, build(note.trim()));
      clearNote();
      setOpen(false);
      toast.success(res.message);
      router.refresh();
    } catch (e) {
      setError(`Couldn't save: ${(e as Error).message} Your note is kept here.`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger && <DialogTrigger render={trigger}>{triggerLabel}</DialogTrigger>}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Field data-invalid={error ? true : undefined}>
          <FieldLabel htmlFor={`note-${title}`}>Reason</FieldLabel>
          <Textarea
            id={`note-${title}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={placeholder}
            rows={4}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          <FieldDescription>Required, at least {MIN_NOTE_LENGTH} characters. Saved in the claim&apos;s history.</FieldDescription>
          {error && <FieldError>{error}</FieldError>}
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button variant={destructive ? "destructive" : "default"} onClick={submit} disabled={saving}>
            {saving ? "Saving…" : submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

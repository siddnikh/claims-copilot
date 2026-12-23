"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { CheckCircle2Icon, FileIcon, Loader2Icon, ShieldCheckIcon, TriangleAlertIcon, UploadIcon, XCircleIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { FieldApiError, registerClaim, submitClaim, uploadClaimFile } from "@/api/claims";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PLAN_LABEL } from "@/lib/claims/queue-params";
import type { ClaimTypeOption, RegisterResult } from "@/lib/claims/intake";
import { formatBytes, formatInr } from "@/lib/format";
import { cn } from "@/lib/utils";

const ACCEPT_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const ACCEPT_EXT = /\.(pdf|jpe?g|png|webp)$/i;
const ACCEPT_ATTR = ".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp";

type Item = {
  key: string;
  file: File;
  state: "waiting" | "uploading" | "done" | "failed" | "rejected";
  progress: number;
  error?: string;
  pages?: number;
};

type Phase = "edit" | "registering" | "uploading" | "starting";

type Limits = { maxFileBytes: number; maxFiles: number; maxPages: number };

const fileKey = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

function rejectReason(file: File, limits: Limits): string | null {
  const typeOk = ACCEPT_MIME.includes(file.type) || (!file.type && ACCEPT_EXT.test(file.name));
  if (!typeOk) return "Not a PDF, JPEG, PNG or WebP file.";
  if (file.size === 0) return "The file is empty.";
  if (file.size > limits.maxFileBytes) return `Larger than ${formatBytes(limits.maxFileBytes)}.`;
  return null;
}

export function RegisterForm({ claimTypes, limits }: { claimTypes: ClaimTypeOption[]; limits: Limits }) {
  const router = useRouter();
  const [externalId, setExternalId] = useState("");
  const [policyNumber, setPolicyNumber] = useState("");
  const [claimType, setClaimType] = useState(claimTypes[0]?.id ?? "inpatient");
  const [network, setNetwork] = useState("yes");
  const [intimatedAt, setIntimatedAt] = useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [registered, setRegistered] = useState<RegisterResult | null>(null);
  const [phase, setPhase] = useState<Phase>("edit");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const leaving = useRef(false);

  const busy = phase !== "edit";
  const pending = items.filter((i) => i.state === "waiting" || i.state === "failed");
  const usable = items.filter((i) => i.state !== "rejected");

  useEffect(() => {
    if (!busy && !registered) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (!leaving.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy, registered]);

  const patch = (key: string, change: Partial<Item>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...change } : i)));

  const addFiles = (files: FileList | File[]) => {
    const incoming = [...files];
    setItems((list) => {
      const known = new Set(list.map((i) => i.key));
      const added: Item[] = [];
      for (const file of incoming) {
        const key = fileKey(file);
        if (known.has(key)) continue;
        known.add(key);
        const reason = rejectReason(file, limits);
        added.push({ key, file, state: reason ? "rejected" : "waiting", progress: 0, error: reason ?? undefined });
      }
      const total = list.filter((i) => i.state !== "rejected").length;
      let room = limits.maxFiles - total;
      return [
        ...list,
        ...added.map((i) => {
          if (i.state === "rejected") return i;
          if (room <= 0) return { ...i, state: "rejected" as const, error: `A claim can have at most ${limits.maxFiles} files.` };
          room--;
          return i;
        }),
      ];
    });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (busy) return;
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  };

  const showError = (err: unknown) => setFormError((err as Error).message);

  const submit = async () => {
    setFormError(null);
    setFieldErrors({});
    const errors: Record<string, string> = {};
    if (!externalId.trim()) errors.externalId = "Enter the claim id.";
    if (!policyNumber.trim()) errors.policyNumber = "Enter the policy number.";
    if (usable.length === 0) errors.files = "Add at least one file: the claim form, bills, discharge summary and any other pages.";
    if (Object.keys(errors).length) return setFieldErrors(errors);

    let reg = registered;
    if (!reg) {
      setPhase("registering");
      try {
        reg = await registerClaim({
          externalId: externalId.trim(),
          policyNumber: policyNumber.trim(),
          claimType,
          network: network === "yes",
          intimatedAt: intimatedAt || null,
        });
        setRegistered(reg);
      } catch (err) {
        setPhase("edit");
        const field = err instanceof FieldApiError ? err.field : null;
        if (field) setFieldErrors({ [field]: (err as Error).message });
        else showError(err);
        return;
      }
    }

    setPhase("uploading");
    let failed = 0;
    for (const item of pending) {
      patch(item.key, { state: "uploading", progress: 0, error: undefined });
      try {
        const stored = await uploadClaimFile(reg.claim.id, item.file, (p) => patch(item.key, { progress: p }));
        patch(item.key, { state: "done", progress: 1, pages: stored.pageCount });
      } catch (err) {
        failed++;
        patch(item.key, { state: "failed", error: (err as Error).message });
      }
    }
    if (failed > 0 || items.every((i) => i.state === "rejected")) {
      setPhase("edit");
      setFormError(
        failed === 1
          ? "1 file couldn't be added. The claim and the other files are saved. Remove it or try it again, then continue."
          : `${failed} files couldn't be added. The claim and the other files are saved. Remove them or try them again, then continue.`,
      );
      return;
    }

    setPhase("starting");
    try {
      const started = await submitClaim(reg.claim.id);
      leaving.current = true;
      toast.success(`${started.externalId} registered: reading ${started.pages} ${started.pages === 1 ? "page" : "pages"} from ${started.files} ${started.files === 1 ? "file" : "files"}.`);
      router.push(`/claims/${encodeURIComponent(started.id)}`);
    } catch (err) {
      setPhase("edit");
      showError(err);
    }
  };

  const doneCount = items.filter((i) => i.state === "done").length;
  const label =
    phase === "registering"
      ? "Checking the policy with the core system…"
      : phase === "uploading"
        ? `Uploading ${Math.min(doneCount + 1, usable.length)} of ${usable.length}…`
        : phase === "starting"
          ? "Starting to read pages…"
          : registered
            ? "Continue"
            : "Register and start reading";

  return (
    <form
      className="flex flex-col gap-6"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={!!fieldErrors.externalId || undefined}>
          <FieldLabel htmlFor="externalId">Claim id</FieldLabel>
          <Input
            id="externalId"
            value={externalId}
            onChange={(e) => setExternalId(e.target.value)}
            disabled={busy || !!registered}
            aria-invalid={!!fieldErrors.externalId || undefined}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            placeholder="CLM014"
            className="font-mono"
            required
          />
          {fieldErrors.externalId ? <FieldError>{fieldErrors.externalId}</FieldError> : <FieldDescription>As printed on the claim form.</FieldDescription>}
        </Field>
        <Field data-invalid={!!fieldErrors.policyNumber || undefined}>
          <FieldLabel htmlFor="policyNumber">Policy number</FieldLabel>
          <Input
            id="policyNumber"
            value={policyNumber}
            onChange={(e) => setPolicyNumber(e.target.value)}
            disabled={busy || !!registered}
            aria-invalid={!!fieldErrors.policyNumber || undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="STH2400074"
            className="font-mono"
            required
          />
          {fieldErrors.policyNumber ? (
            <FieldError>{fieldErrors.policyNumber}</FieldError>
          ) : (
            <FieldDescription>Checked with the core system before any file is uploaded.</FieldDescription>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="claimType">Claim type</FieldLabel>
          <Select items={claimTypes.map((t) => ({ value: t.id, label: t.label }))} value={claimType} onValueChange={(v) => v && setClaimType(String(v))} disabled={busy || !!registered}>
            <SelectTrigger id="claimType" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {claimTypes.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field data-invalid={!!fieldErrors.intimatedAt || undefined}>
          <FieldLabel htmlFor="intimatedAt">Intimation date (optional)</FieldLabel>
          <Input
            id="intimatedAt"
            type="date"
            value={intimatedAt}
            onChange={(e) => setIntimatedAt(e.target.value)}
            disabled={busy || !!registered}
            aria-invalid={!!fieldErrors.intimatedAt || undefined}
          />
          {fieldErrors.intimatedAt ? (
            <FieldError>{fieldErrors.intimatedAt}</FieldError>
          ) : (
            <FieldDescription>When the member first reported the claim. Delay interest runs from this date.</FieldDescription>
          )}
        </Field>
        <Field className="sm:col-span-2">
          <FieldLabel id="network-label">Hospital</FieldLabel>
          <RadioGroup aria-labelledby="network-label" value={network} onValueChange={(v) => setNetwork(String(v))} className="flex gap-6" disabled={busy || !!registered}>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="yes" />
              Network hospital
            </label>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="no" />
              Non-network hospital
            </label>
          </RadioGroup>
        </Field>
      </FieldGroup>

      {registered && (
        <Alert>
          {registered.member ? <ShieldCheckIcon aria-hidden /> : <TriangleAlertIcon aria-hidden className="text-warning" />}
          <AlertTitle>
            {registered.member
              ? `Policy ${policyNumber.trim().toUpperCase()}: ${registered.member.memberName}, ${PLAN_LABEL[registered.member.plan.toUpperCase()] ?? registered.member.plan} plan`
              : `Claim ${registered.claim.externalId} is registered`}
          </AlertTitle>
          <AlertDescription>
            {registered.member
              ? `${registered.member.age} years, ${registered.member.gender}. Sum insured ${formatInr(registered.member.sumInsuredPaise)}. Claim ${registered.claim.externalId} is registered.`
              : registered.policyWarning}
          </AlertDescription>
        </Alert>
      )}

      <Field data-invalid={!!fieldErrors.files || undefined}>
        <FieldLabel htmlFor="files">Files</FieldLabel>
        <label
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "flex cursor-pointer flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-8 text-center text-sm transition-colors has-[:focus-visible]:border-ring has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50",
            dragging && "border-primary bg-primary/5",
            busy && "cursor-not-allowed opacity-60",
            fieldErrors.files && "border-destructive",
          )}
        >
          <UploadIcon aria-hidden className="size-5 text-muted-foreground" />
          <span>
            <span className="font-medium text-primary">Choose files</span> or drop them here
          </span>
          <span className="text-xs text-muted-foreground">
            PDF, JPEG, PNG or WebP. Up to {limits.maxFiles} files and {limits.maxPages} pages; each file up to {formatBytes(limits.maxFileBytes)}.
          </span>
          <input
            id="files"
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPT_ATTR}
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              if (e.target.files?.length) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
        </label>
        {fieldErrors.files && <FieldError>{fieldErrors.files}</FieldError>}
      </Field>

      {items.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border" aria-label="Files to upload">
          {items.map((item) => (
            <li key={item.key} className="flex items-center gap-3 px-3 py-2 text-sm">
              {item.state === "done" ? (
                <CheckCircle2Icon aria-label="Uploaded" className="size-4 shrink-0 text-success" />
              ) : item.state === "failed" || item.state === "rejected" ? (
                <XCircleIcon aria-label="Not added" className="size-4 shrink-0 text-destructive" />
              ) : item.state === "uploading" ? (
                <Loader2Icon aria-label="Uploading" className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
              ) : (
                <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-baseline gap-2">
                  <span className="truncate font-medium">{item.file.name}</span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {formatBytes(item.file.size)}
                    {item.pages != null && ` · ${item.pages} ${item.pages === 1 ? "page" : "pages"}`}
                  </span>
                </div>
                {item.state === "uploading" && (
                  <span
                    role="progressbar"
                    aria-label={`Uploading ${item.file.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(item.progress * 100)}
                    className="block h-1 w-full overflow-hidden rounded-full bg-muted"
                  >
                    <span className="block h-full bg-primary transition-[width]" style={{ width: `${Math.round(item.progress * 100)}%` }} />
                  </span>
                )}
                {item.error && <span className="text-xs text-destructive">{item.error}</span>}
              </div>
              {item.state !== "done" && item.state !== "uploading" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${item.file.name}`}
                  disabled={busy}
                  onClick={() => setItems((list) => list.filter((i) => i.key !== item.key))}
                >
                  <XIcon />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {formError && (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>{formError}</AlertTitle>
        </Alert>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={() => router.push("/claims")}>
          {registered ? "Back to queue" : "Cancel"}
        </Button>
        <Button type="submit" disabled={busy}>
          {busy && <Loader2Icon aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {label}
        </Button>
      </div>
    </form>
  );
}

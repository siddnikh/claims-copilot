"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AUDIT_TYPE_GROUPS, auditSearch, type AuditQuery } from "@/lib/audit-log";

const ALL = "all";

export function AuditFilters({ query, actors }: { query: AuditQuery; actors: { value: string; label: string }[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<AuditQuery>({ ...query, cursor: undefined });

  const actorItems = [{ value: ALL, label: "Everyone" }, ...actors];
  const typeItems = [{ value: ALL, label: "All events" }, ...AUDIT_TYPE_GROUPS];
  if (draft.type && !typeItems.some((t) => t.value === draft.type)) typeItems.push({ value: draft.type, label: draft.type });

  const apply = (next: AuditQuery) => {
    setDraft(next);
    startTransition(() => router.replace(`/audit?${auditSearch({ ...next, cursor: undefined })}`, { scroll: false }));
  };

  return (
    <form
      className="flex flex-wrap items-end gap-3"
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        apply(draft);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Actor</span>
        <Select items={actorItems} value={draft.actor ?? ALL} onValueChange={(v) => apply({ ...draft, actor: v && v !== ALL ? v : undefined })}>
          <SelectTrigger size="sm" className="min-w-40" aria-label="Actor">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {actorItems.map((a) => (
              <SelectItem key={a.value} value={a.value}>
                {a.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Event type</span>
        <Select items={typeItems} value={draft.type ?? ALL} onValueChange={(v) => apply({ ...draft, type: v && v !== ALL ? v : undefined })}>
          <SelectTrigger size="sm" className="min-w-44" aria-label="Event type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {typeItems.map((t) => (
              <SelectItem key={t.value} value={t.value}>
                {t.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="audit-claim" className="text-xs text-muted-foreground">
          Claim id
        </Label>
        <Input id="audit-claim" className="h-7 w-40" placeholder="e.g. CLM013" value={draft.claim ?? ""} onChange={(e) => setDraft({ ...draft, claim: e.target.value.trim() || undefined })} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="audit-from" className="text-xs text-muted-foreground">
          From
        </Label>
        <Input id="audit-from" type="date" className="h-7 w-36" value={draft.from ?? ""} onChange={(e) => setDraft({ ...draft, from: e.target.value || undefined })} />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="audit-to" className="text-xs text-muted-foreground">
          To
        </Label>
        <Input id="audit-to" type="date" className="h-7 w-36" value={draft.to ?? ""} onChange={(e) => setDraft({ ...draft, to: e.target.value || undefined })} />
      </div>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        Apply
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => apply({})}>
        Clear
      </Button>
      {pending && <span className="pb-1 text-xs text-muted-foreground">Updating…</span>}
    </form>
  );
}

"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import type { Invite } from "@/lib/users";

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    toast.error("Couldn't copy. Select the link and copy it by hand.");
    return false;
  }
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={async () => {
        if (await copy(text)) {
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        }
      }}
    >
      {done ? <CheckIcon /> : <CopyIcon />}
      {done ? "Copied" : label}
    </Button>
  );
}

// Shown once: the token is stored only as a hash, so the link can't be shown again later.
export function InviteLinks({ invites }: { invites: Invite[] }) {
  const all = invites.map((i) => `${i.user.name}: ${i.inviteUrl}`).join("\n");
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">
        Send each person their own link through Starr&apos;s internal channel. Links work once and expire on{" "}
        {formatDateTime(invites[0]?.expiresAt)}. This is the only time they are shown; if one gets lost, send a new link from the row menu.
      </p>
      <ul className="flex flex-col divide-y rounded-lg border">
        {invites.map((i) => (
          <li key={i.user.id} className="flex flex-col gap-2 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">
                {i.user.name} <span className="font-normal text-muted-foreground">· {i.user.email}</span>
              </span>
              <CopyButton text={i.inviteUrl} label="Copy link" />
            </div>
            <code className="block truncate rounded bg-muted px-2 py-1 font-mono text-xs select-all" title={i.inviteUrl}>
              {i.inviteUrl}
            </code>
          </li>
        ))}
      </ul>
      {invites.length > 1 && (
        <div>
          <CopyButton text={all} label="Copy all as text" />
        </div>
      )}
    </div>
  );
}

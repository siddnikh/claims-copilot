"use client";

import { useSyncExternalStore } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { isMacPlatform } from "@/hooks/use-shortcuts";
import { comboLabel, SHORTCUT_GROUPS } from "@/lib/shortcuts";

const noop = () => () => {};

export function ShortcutKeys({ combo }: { combo: string }) {
  const isMac = useSyncExternalStore(noop, isMacPlatform, () => true);
  return (
    <KbdGroup>
      {comboLabel(combo, isMac).map((k, i) => (k === "then" ? <span key={i} className="text-xs text-muted-foreground">then</span> : <Kbd key={i}>{k}</Kbd>))}
    </KbdGroup>
  );
}

export function ShortcutSheet({ open, onOpenChange, enabled }: { open: boolean; onOpenChange: (open: boolean) => void; enabled: boolean }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            {enabled
              ? "Shortcuts are off while you type in a text box."
              : "Shortcuts are turned off in your account settings. Turn them on from Account to use these keys."}
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="max-h-[60vh] pr-3">
          <div className="grid gap-6 sm:grid-cols-2">
            {SHORTCUT_GROUPS.map((g) => (
              <section key={g.scope} className="flex flex-col gap-2">
                <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.scope}</h3>
                <dl className="flex flex-col gap-1.5">
                  {g.items.map((item) => (
                    <div key={g.scope + item.combo + item.label} className="flex items-center justify-between gap-3 text-sm">
                      <dt>{item.label}</dt>
                      <dd className="shrink-0">
                        <ShortcutKeys combo={item.combo} />
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

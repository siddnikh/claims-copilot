"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { FileSearchIcon, KeyboardIcon, LayoutListIcon, MoonIcon, SunIcon, UserIcon } from "lucide-react";
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@/components/ui/command";
import { claimSearchHref, navFor } from "@/components/app/nav";
import { useTheme } from "@/components/app/theme";
import { useCurrentUser } from "@/components/app/user-provider";

export function CommandMenu({ open, onOpenChange, onShowShortcuts }: { open: boolean; onOpenChange: (open: boolean) => void; onShowShortcuts: () => void }) {
  const router = useRouter();
  const user = useCurrentUser();
  const { resolvedTheme, setTheme } = useTheme();
  const [query, setQuery] = useState("");

  const run = (fn: () => void) => {
    onOpenChange(false);
    setQuery("");
    fn();
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange} title="Command palette" description="Go to a claim or a page">
      <Command>
        <CommandInput placeholder="Claim id or page…" value={query} onValueChange={setQuery} />
        <CommandList>
          <CommandEmpty>Nothing matches. Press Enter on a claim id to search the queue.</CommandEmpty>
          {query.trim() && (
            <CommandGroup heading="Claim">
              <CommandItem value={`claim ${query}`} onSelect={() => run(() => router.push(claimSearchHref(query)))}>
                <FileSearchIcon />
                Find claim “{query.trim()}”
              </CommandItem>
            </CommandGroup>
          )}
          <CommandGroup heading="Go to">
            {navFor(user.role).map((item) => (
              <CommandItem key={item.href} value={item.label} onSelect={() => run(() => router.push(item.href))}>
                <LayoutListIcon />
                {item.label}
              </CommandItem>
            ))}
            <CommandItem value="Account" onSelect={() => run(() => router.push("/account"))}>
              <UserIcon />
              Account
            </CommandItem>
          </CommandGroup>
          <CommandGroup heading="Settings">
            <CommandItem value="Keyboard shortcuts" onSelect={() => run(onShowShortcuts)}>
              <KeyboardIcon />
              Keyboard shortcuts
              <CommandShortcut>?</CommandShortcut>
            </CommandItem>
            <CommandItem value="Toggle dark mode theme" onSelect={() => run(() => setTheme(resolvedTheme === "dark" ? "light" : "dark"))}>
              {resolvedTheme === "dark" ? <SunIcon /> : <MoonIcon />}
              {resolvedTheme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

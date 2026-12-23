"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CommandMenu } from "@/components/app/command-menu";
import { IdleLock } from "@/components/app/idle-lock";
import { ShortcutSheet } from "@/components/app/shortcut-sheet";
import { SiteFooter } from "@/components/app/site-footer";
import { ThemeSync } from "@/components/app/theme";
import { TopBar } from "@/components/app/top-bar";
import { UserProvider, useCurrentUser } from "@/components/app/user-provider";
import { ShortcutsEnabledContext, useShortcuts } from "@/hooks/use-shortcuts";
import type { SessionUser } from "@/lib/auth/dal";

function Shell({ authAt, children }: { authAt: number; children: ReactNode }) {
  const user = useCurrentUser();
  const router = useRouter();
  const [sheet, setSheet] = useState(false);
  const [command, setCommand] = useState(false);
  const enabled = user.preferences.shortcuts;

  useShortcuts([
    { combo: "?", handler: () => setSheet(true) },
    { combo: "mod+k", handler: () => setCommand((o) => !o), allowInInputs: true },
    { combo: "g q", handler: () => router.push("/claims") },
    { combo: "g m", handler: () => router.push("/metrics") },
  ], { enabled });

  return (
    <ShortcutsEnabledContext value={enabled}>
    <div data-density={user.preferences.density} className="flex min-h-svh flex-col">
      <ThemeSync theme={user.preferences.theme} />
      <TopBar onOpenCommand={() => setCommand(true)} onShowShortcuts={() => setSheet(true)} />
      <main id="main" className="mx-auto flex w-full max-w-screen-2xl flex-1 flex-col px-4 py-6">
        {children}
      </main>
      <SiteFooter />
      <ShortcutSheet open={sheet} onOpenChange={setSheet} enabled={enabled} />
      <CommandMenu open={command} onOpenChange={setCommand} onShowShortcuts={() => setSheet(true)} />
      <IdleLock authAt={authAt} />
    </div>
    </ShortcutsEnabledContext>
  );
}

export function AppShell({ user, authAt, children }: { user: SessionUser; authAt: number; children: ReactNode }) {
  return (
    <UserProvider user={user}>
      <TooltipProvider delay={300}>
        <Shell authAt={authAt}>{children}</Shell>
      </TooltipProvider>
    </UserProvider>
  );
}

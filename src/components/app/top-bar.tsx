"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { SearchIcon } from "lucide-react";
import { Brand } from "@/components/app/brand";
import { claimSearchHref, navFor } from "@/components/app/nav";
import { ShortcutKeys } from "@/components/app/shortcut-sheet";
import { UserMenu } from "@/components/app/user-menu";
import { useCurrentUser } from "@/components/app/user-provider";
import { cn } from "@/lib/utils";

export function TopBar({ onOpenCommand, onShowShortcuts }: { onOpenCommand: () => void; onShowShortcuts: () => void }) {
  const user = useCurrentUser();
  const pathname = usePathname();
  const router = useRouter();
  const [query, setQuery] = useState("");

  return (
    <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="mx-auto flex h-12 w-full max-w-screen-2xl items-center gap-4 px-4">
        <Brand href="/claims" />
        <nav aria-label="Main" className="flex items-center gap-1">
          {navFor(user.role).map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative rounded-md px-2 py-1 text-sm text-muted-foreground transition-colors hover:text-foreground",
                  active && "font-medium text-foreground after:absolute after:inset-x-2 after:-bottom-[9px] after:h-0.5 after:rounded-full after:bg-primary",
                )}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <form
            role="search"
            className="relative hidden md:block"
            onSubmit={(e) => {
              e.preventDefault();
              if (query.trim()) router.push(claimSearchHref(query));
            }}
          >
            <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <label htmlFor="claim-search" className="sr-only">
              Find a claim by id
            </label>
            <input
              id="claim-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Claim id, e.g. CLM014"
              autoComplete="off"
              spellCheck={false}
              className="h-7 w-52 rounded-md border border-input bg-transparent pr-2 pl-7 font-mono text-xs outline-none placeholder:font-sans placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </form>
          <button
            type="button"
            onClick={onOpenCommand}
            className="hidden items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted sm:flex"
            aria-label="Open command palette"
          >
            <ShortcutKeys combo="mod+k" />
          </button>
          <UserMenu onShowShortcuts={onShowShortcuts} />
        </div>
      </div>
    </header>
  );
}

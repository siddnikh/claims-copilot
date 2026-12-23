"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { KeyboardIcon, LogOutIcon, MonitorIcon, MoonIcon, RotateCcwIcon, SunIcon, UserIcon } from "lucide-react";
import { signOut } from "@/api/auth";
import { updateMe } from "@/api/users";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTheme, type ThemeChoice } from "@/components/app/theme";
import { useCurrentUser, useSetPreferences } from "@/components/app/user-provider";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { initials } from "@/lib/utils";

export function UserMenu({ onShowShortcuts }: { onShowShortcuts: () => void }) {
  const user = useCurrentUser();
  const setPreferences = useSetPreferences();
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const [pending, startTransition] = useTransition();

  const chooseTheme = (value: ThemeChoice) => {
    setTheme(value);
    setPreferences({ ...user.preferences, theme: value });
    updateMe({ preferences: { theme: value } }).catch((e: Error) => toast.error(`Couldn't save your theme: ${e.message}`));
  };

  const doSignOut = () =>
    startTransition(async () => {
      try {
        await signOut();
      } finally {
        router.replace("/sign-in");
        router.refresh();
      }
    });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
        aria-label={`Account menu for ${user.name}`}
      >
        <Avatar size="sm">
          <AvatarFallback className="text-[0.65rem]">{initials(user.name)}</AvatarFallback>
        </Avatar>
        <span className="hidden max-w-32 truncate lg:inline">{user.name}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="truncate text-sm font-medium text-foreground">{user.name}</span>
            <span className="truncate text-xs font-normal">
              {ROLE_LABEL[user.role]} · {user.email}
            </span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onClick={() => router.push("/account")}>
            <UserIcon />
            Account
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onShowShortcuts}>
            <KeyboardIcon />
            Keyboard shortcuts
            <DropdownMenuShortcut>?</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              {theme === "dark" ? <MoonIcon /> : theme === "light" ? <SunIcon /> : <MonitorIcon />}
              Theme
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={theme} onValueChange={(v) => chooseTheme(v as ThemeChoice)}>
                <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem
            onClick={() =>
              updateMe({ tourSeen: false })
                .then(() => toast.success("The tour will show on the next claim you open."))
                .catch((e: Error) => toast.error(`Couldn't reset the tour: ${e.message}`))
            }
          >
            <RotateCcwIcon />
            Show the tour again
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={doSignOut} disabled={pending}>
          <LogOutIcon />
          {pending ? "Signing out…" : "Sign out"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

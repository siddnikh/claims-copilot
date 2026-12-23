"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { SessionUser } from "@/lib/auth/dal";
import type { Preferences } from "@/lib/preferences";

type Ctx = { user: SessionUser; setPreferences: (p: Preferences) => void };

const UserContext = createContext<Ctx | null>(null);

export function UserProvider({ user: initial, children }: { user: SessionUser; children: ReactNode }) {
  const [preferences, setPreferences] = useState(initial.preferences);
  return <UserContext value={{ user: { ...initial, preferences }, setPreferences }}>{children}</UserContext>;
}

// The signed-in user inside the (app) shell. For display only: server code checks roles itself.
export function useCurrentUser(): SessionUser {
  const ctx = useContext(UserContext);
  if (!ctx) throw new Error("useCurrentUser must be used inside the (app) shell");
  return ctx.user;
}

export function useSetPreferences() {
  const ctx = useContext(UserContext);
  if (!ctx) throw new Error("useSetPreferences must be used inside the (app) shell");
  return ctx.setPreferences;
}

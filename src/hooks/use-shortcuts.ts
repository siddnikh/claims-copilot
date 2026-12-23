"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import { createShortcutMatcher, type Binding } from "@/lib/shortcuts";

export type Shortcut = Binding & { handler: (e: KeyboardEvent) => void };

// Set from the officer's preference in the app shell; screens don't need to read it.
export const ShortcutsEnabledContext = createContext(true);

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit", "reset"].includes(type);
  }
  return target.getAttribute("role") === "combobox" || target.getAttribute("role") === "textbox";
}

export function isMacPlatform() {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

// Shortcuts are off inside text inputs unless a binding opts in (e.g. "mod+enter" to submit a dialog).
export function useShortcuts(shortcuts: Shortcut[], { enabled = true }: { enabled?: boolean } = {}) {
  const globalEnabled = useContext(ShortcutsEnabledContext);
  const latest = useRef(shortcuts);
  useEffect(() => {
    latest.current = shortcuts;
  });
  const signature = shortcuts.map((s) => `${s.combo}:${s.allowInInputs ? 1 : 0}`).join("|");

  useEffect(() => {
    if (!enabled || !globalEnabled) return;
    const combos = signature.split("|").filter(Boolean).map((entry, index) => ({ combo: entry.slice(0, entry.lastIndexOf(":")), allowInInputs: entry.endsWith(":1"), index }));
    const matcher = createShortcutMatcher(combos, isMacPlatform());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const hit = matcher.handle(e, performance.now(), isEditableTarget(e.target));
      if (!hit) return;
      const shortcut = latest.current[hit.index];
      if (!shortcut) return;
      e.preventDefault();
      shortcut.handler(e);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, globalEnabled, signature]);
}

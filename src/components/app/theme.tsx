"use client";

import { useEffect, useSyncExternalStore } from "react";

import { THEME_STORAGE_KEY, type ThemeChoice } from "@/lib/theme";

export type { ThemeChoice };

const THEME_EVENT = "cc-theme-change";

function stored(): ThemeChoice {
  try {
    const t = localStorage.getItem(THEME_STORAGE_KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

function systemDark() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function apply(theme: ThemeChoice) {
  document.documentElement.classList.toggle("dark", theme === "dark" || (theme === "system" && systemDark()));
}

export function setTheme(theme: ThemeChoice) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {}
  apply(theme);
  window.dispatchEvent(new Event(THEME_EVENT));
}

function subscribe(onChange: () => void) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onMedia = () => {
    if (stored() === "system") apply("system");
    onChange();
  };
  window.addEventListener(THEME_EVENT, onChange);
  window.addEventListener("storage", onChange);
  media.addEventListener("change", onMedia);
  return () => {
    window.removeEventListener(THEME_EVENT, onChange);
    window.removeEventListener("storage", onChange);
    media.removeEventListener("change", onMedia);
  };
}

export function useTheme(): { theme: ThemeChoice; resolvedTheme: "light" | "dark"; setTheme: (t: ThemeChoice) => void } {
  const theme = useSyncExternalStore(subscribe, stored, () => "system" as const);
  const dark = useSyncExternalStore(subscribe, () => theme === "dark" || (theme === "system" && systemDark()), () => false);
  return { theme, resolvedTheme: dark ? "dark" : "light", setTheme };
}

// The account preference is the source of truth across devices; localStorage only makes first paint right.
export function ThemeSync({ theme }: { theme: ThemeChoice }) {
  useEffect(() => {
    if (stored() !== theme) setTheme(theme);
  }, [theme]);
  return null;
}

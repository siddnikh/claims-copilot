"use client";

import { useEffect, useState } from "react";

// Keeps unsaved text (override notes, query letters) in sessionStorage, so an idle sign-out never loses it:
// signing back in in the same tab restores it. Call clear() after a successful save.
export function useSessionDraft(key: string, initial = "") {
  const storageKey = `cc-draft:${key}`;
  const [value, setValue] = useState(initial);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sessionStorage only exists after mount
      if (saved !== null) setValue(saved);
    } catch {}
  }, [storageKey]);

  const update = (next: string) => {
    setValue(next);
    try {
      if (next) sessionStorage.setItem(storageKey, next);
      else sessionStorage.removeItem(storageKey);
    } catch {}
  };

  const clear = () => update("");

  return [value, update, clear] as const;
}

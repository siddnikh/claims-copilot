// Combo syntax: "?", "n", "[", "shift+j", "alt+1", "mod+k" (Cmd on Mac, Ctrl elsewhere), "mod+enter", "escape",
// and two-key sequences separated by a space: "g q".

export type KeyLike = {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
};

type Step = { key: string; mod: boolean; ctrl: boolean; meta: boolean; alt: boolean; shift: boolean };

const ALIASES: Record<string, string> = { esc: "escape", return: "enter", space: " ", plus: "+", minus: "-" };

export function parseCombo(combo: string): Step[] {
  return combo
    .trim()
    .split(/\s+/)
    .map((part) => {
      const tokens = part === "+" ? ["+"] : part.split("+").map((t) => (t === "" ? "+" : t.toLowerCase()));
      const key = tokens[tokens.length - 1];
      const mods = new Set(tokens.slice(0, -1));
      return {
        key: ALIASES[key] ?? key,
        mod: mods.has("mod"),
        ctrl: mods.has("ctrl"),
        meta: mods.has("meta") || mods.has("cmd"),
        alt: mods.has("alt") || mods.has("option"),
        shift: mods.has("shift"),
      };
    });
}

const isLetter = (k: string) => /^[a-z]$/.test(k);
const isDigit = (k: string) => /^[0-9]$/.test(k);

export function matchesStep(e: KeyLike, step: Step, isMac: boolean): boolean {
  const wantMeta = step.meta || (step.mod && isMac);
  const wantCtrl = step.ctrl || (step.mod && !isMac);
  if (e.metaKey !== wantMeta || e.ctrlKey !== wantCtrl || e.altKey !== step.alt) return false;
  const pressed = e.key.toLowerCase();
  if (isLetter(step.key)) {
    if (e.shiftKey !== step.shift) return false;
    // Alt changes e.key on Mac ("alt+j" gives "∆"), so fall back to the physical key.
    return pressed === step.key || e.code === `Key${step.key.toUpperCase()}`;
  }
  if (isDigit(step.key)) {
    if (e.shiftKey !== step.shift) return false;
    return pressed === step.key || e.code === `Digit${step.key}`;
  }
  // Symbols like "?" or "+" need Shift on most layouts; only check Shift when the combo names it.
  if (step.shift && !e.shiftKey) return false;
  return pressed === step.key;
}

export type Binding = { combo: string; allowInInputs?: boolean };

export const SEQUENCE_TIMEOUT_MS = 1000;

// Feed every keydown; returns the binding that completed on this key, if any.
export function createShortcutMatcher<B extends Binding>(bindings: B[], isMac: boolean) {
  const parsed = bindings.map((b) => ({ binding: b, steps: parseCombo(b.combo) }));
  let pending: { first: KeyLike; at: number } | null = null;

  return {
    handle(e: KeyLike, now: number, inInput: boolean): B | undefined {
      if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return undefined;
      const candidates = parsed.filter((p) => !inInput || p.binding.allowInInputs);
      if (pending && now - pending.at <= SEQUENCE_TIMEOUT_MS) {
        const first = pending.first;
        pending = null;
        const seq = candidates.find((p) => p.steps.length === 2 && matchesStep(first, p.steps[0], isMac) && matchesStep(e, p.steps[1], isMac));
        if (seq) return seq.binding;
      }
      pending = null;
      const single = candidates.find((p) => p.steps.length === 1 && matchesStep(e, p.steps[0], isMac));
      if (single) return single.binding;
      if (candidates.some((p) => p.steps.length === 2 && matchesStep(e, p.steps[0], isMac))) pending = { first: e, at: now };
      return undefined;
    },
    reset() {
      pending = null;
    },
  };
}

// Human-readable keys for <Kbd>: "mod+k" → ["⌘", "K"] on Mac, ["Ctrl", "K"] elsewhere; "g q" → ["G", "then", "Q"].
export function comboLabel(combo: string, isMac: boolean): string[] {
  const names: Record<string, string> = { enter: "Enter", escape: "Esc", " ": "Space" };
  return parseCombo(combo).flatMap((s, i) => {
    const parts: string[] = [];
    if (i > 0) parts.push("then");
    if (s.mod) parts.push(isMac ? "⌘" : "Ctrl");
    if (s.ctrl) parts.push("Ctrl");
    if (s.meta) parts.push("⌘");
    if (s.alt) parts.push(isMac ? "⌥" : "Alt");
    if (s.shift) parts.push("Shift");
    parts.push(names[s.key] ?? (s.key.length === 1 ? s.key.toUpperCase() : s.key));
    return parts;
  });
}

// The complete list (UX spec 3.8), shown in the shortcut sheet. Screens register their own handlers.
export const SHORTCUT_GROUPS: { scope: string; items: { combo: string; label: string }[] }[] = [
  {
    scope: "Everywhere",
    items: [
      { combo: "?", label: "Show keyboard shortcuts" },
      { combo: "mod+k", label: "Command palette: go to a claim, pick next, switch tab" },
      { combo: "g q", label: "Go to the queue" },
      { combo: "g m", label: "Go to metrics" },
    ],
  },
  {
    scope: "Queue",
    items: [
      { combo: "j", label: "Next row" },
      { combo: "k", label: "Previous row" },
      { combo: "enter", label: "Open claim" },
      { combo: "n", label: "Pick next claim" },
      { combo: "a", label: "Assign selected to me" },
      { combo: "/", label: "Search" },
      { combo: "f", label: "Filters" },
      { combo: "1", label: "Switch tab (1 to 7)" },
    ],
  },
  {
    scope: "Claim",
    items: [
      { combo: "[", label: "Previous page" },
      { combo: "]", label: "Next page" },
      { combo: "-", label: "Zoom out" },
      { combo: "+", label: "Zoom in" },
      { combo: "0", label: "Fit width" },
      { combo: "r", label: "Rotate page" },
      { combo: "alt+1", label: "Summary, Lines, Fraud, Identity, History, Ask (Alt+1 to Alt+6)" },
      { combo: "j", label: "Next field or line" },
      { combo: "k", label: "Previous field or line" },
      { combo: "x", label: "Mark line \"I disagree\"" },
      { combo: "a", label: "Approve proposal, then confirm with Cmd/Ctrl+Enter" },
      { combo: "o", label: "Change decision" },
      { combo: "q", label: "Raise query" },
      { combo: "shift+j", label: "Next claim in the queue tab" },
      { combo: "shift+k", label: "Previous claim in the queue tab" },
      { combo: "n", label: "Next claim (after deciding)" },
    ],
  },
  {
    scope: "Dialogs",
    items: [
      { combo: "escape", label: "Close" },
      { combo: "mod+enter", label: "Submit" },
    ],
  },
];

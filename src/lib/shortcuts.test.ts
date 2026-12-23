import { describe, expect, test } from "bun:test";
import { comboLabel, createShortcutMatcher, matchesStep, parseCombo, SEQUENCE_TIMEOUT_MS, type KeyLike } from "@/lib/shortcuts";

const key = (k: string, mods: Partial<KeyLike> = {}): KeyLike => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

describe("matchesStep", () => {
  test("mod means Cmd on Mac and Ctrl elsewhere", () => {
    const [step] = parseCombo("mod+k");
    expect(matchesStep(key("k", { metaKey: true }), step, true)).toBe(true);
    expect(matchesStep(key("k", { ctrlKey: true }), step, true)).toBe(false);
    expect(matchesStep(key("k", { ctrlKey: true }), step, false)).toBe(true);
  });

  test("letters need the exact shift state", () => {
    expect(matchesStep(key("J", { shiftKey: true }), parseCombo("shift+j")[0], true)).toBe(true);
    expect(matchesStep(key("J", { shiftKey: true }), parseCombo("j")[0], true)).toBe(false);
  });

  test("symbols ignore shift; alt on Mac falls back to the physical key", () => {
    expect(matchesStep(key("?", { shiftKey: true }), parseCombo("?")[0], true)).toBe(true);
    expect(matchesStep(key("¡", { altKey: true, code: "Digit1" }), parseCombo("alt+1")[0], true)).toBe(true);
    expect(matchesStep(key("[", {}), parseCombo("[")[0], true)).toBe(true);
    expect(matchesStep(key("Enter", { metaKey: true }), parseCombo("mod+enter")[0], true)).toBe(true);
  });
});

describe("createShortcutMatcher", () => {
  const bindings = [{ combo: "g q" }, { combo: "g m" }, { combo: "n" }, { combo: "mod+enter", allowInInputs: true }];

  test("two-key sequences within the timeout", () => {
    const m = createShortcutMatcher(bindings, true);
    expect(m.handle(key("g"), 0, false)).toBeUndefined();
    expect(m.handle(key("q"), 300, false)?.combo).toBe("g q");
  });

  test("sequence expires", () => {
    const m = createShortcutMatcher(bindings, true);
    m.handle(key("g"), 0, false);
    expect(m.handle(key("q"), SEQUENCE_TIMEOUT_MS + 1, false)).toBeUndefined();
  });

  test("off inside text inputs unless the binding opts in", () => {
    const m = createShortcutMatcher(bindings, true);
    expect(m.handle(key("n"), 0, true)).toBeUndefined();
    expect(m.handle(key("Enter", { metaKey: true }), 0, true)?.combo).toBe("mod+enter");
  });

  test("modifier keys alone don't break a sequence", () => {
    const m = createShortcutMatcher(bindings, true);
    m.handle(key("g"), 0, false);
    m.handle(key("Shift", { shiftKey: true }), 100, false);
    expect(m.handle(key("m"), 200, false)?.combo).toBe("g m");
  });
});

test("comboLabel", () => {
  expect(comboLabel("mod+k", true)).toEqual(["⌘", "K"]);
  expect(comboLabel("mod+k", false)).toEqual(["Ctrl", "K"]);
  expect(comboLabel("g q", true)).toEqual(["G", "then", "Q"]);
  expect(comboLabel("escape", true)).toEqual(["Esc"]);
});

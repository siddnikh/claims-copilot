import { expect, test } from "bun:test";
import { confidenceBand, confidenceTooltip } from "@/lib/confidence";

test("three bands from page confidence", () => {
  expect(confidenceBand({ confidence: 0.95 })).toBe("high");
  expect(confidenceBand({ confidence: 0.9 })).toBe("high");
  expect(confidenceBand({ confidence: 0.82 })).toBe("check");
  expect(confidenceBand({ confidence: 0.7 })).toBe("check");
  expect(confidenceBand({ confidence: 0.69 })).toBe("low");
  expect(confidenceBand({ confidence: null })).toBe("low");
});

test("handwritten, Hindi and rule-flagged pages are at least Check", () => {
  expect(confidenceBand({ confidence: 0.97, handwritten: true })).toBe("check");
  expect(confidenceBand({ confidence: 0.97, language: "hi" })).toBe("check");
  expect(confidenceBand({ confidence: 0.97, language: "en" })).toBe("high");
  expect(confidenceBand({ confidence: 0.97, ruleFlagged: true })).toBe("check");
  expect(confidenceBand({ confidence: 0.5, handwritten: true })).toBe("low");
});

test("tooltip never claims accuracy", () => {
  expect(confidenceTooltip(0.82)).toBe("Reading confidence 0.82: the model's own estimate for this whole page. Not a measured accuracy.");
});

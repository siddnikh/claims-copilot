import { expect, test } from "bun:test";
import { slaFor } from "@/lib/sla";

const received = new Date("2026-12-01T05:00:00Z");
const day = (n: number) => new Date(received.getTime() + (n - 1) * 86_400_000 + 3_600_000);

test("day 1 is the day of receipt", () => {
  expect(slaFor(received, received).label).toBe("Day 1 of 15");
  expect(slaFor(received, day(6)).label).toBe("Day 6 of 15");
});

test("amber from day 10, red from day 13", () => {
  expect(slaFor(received, day(9)).tone).toBe("neutral");
  expect(slaFor(received, day(10)).tone).toBe("warning");
  expect(slaFor(received, day(12)).tone).toBe("warning");
  expect(slaFor(received, day(13)).tone).toBe("destructive");
});

test("past the limit says by how much", () => {
  const s = slaFor(received, day(17));
  expect(s.overBy).toBe(2);
  expect(s.label).toBe("Day 17, 2 over the 15-day limit");
  expect(s.dueAt.toISOString()).toBe("2026-12-16T05:00:00.000Z");
});

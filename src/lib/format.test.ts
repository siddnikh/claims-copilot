import { describe, expect, test } from "bun:test";
import { formatBytes, formatDate, formatDateTime, formatInr, formatInrDelta, formatRelative, formatStay, formatTime, nights, parseInrInput } from "@/lib/format";

describe("formatInr", () => {
  test("en-IN grouping, no space, paise only when present", () => {
    expect(formatInr(12_345_600)).toBe("₹1,23,456");
    expect(formatInr(2_400_000)).toBe("₹24,000");
    expect(formatInr(123_450)).toBe("₹1,234.50");
    expect(formatInr(0)).toBe("₹0");
    expect(formatInr(-120_000)).toBe("−₹1,200");
  });

  test("deltas carry a sign", () => {
    expect(formatInrDelta(120_000)).toBe("+₹1,200");
    expect(formatInrDelta(-120_000)).toBe("−₹1,200");
    expect(formatInrDelta(0)).toBe("₹0");
  });
});

describe("dates", () => {
  test("calendar dates never shift a day, whatever the time zone", () => {
    expect(formatDate("2026-12-14")).toBe("14 Dec 2026");
    expect(formatDate("2026-01-01")).toBe("1 Jan 2026");
  });

  test("instants are shown in India time", () => {
    expect(formatDate(new Date("2026-12-14T20:00:00Z"))).toBe("15 Dec 2026");
    expect(formatTime(new Date("2026-12-16T08:32:00Z"))).toBe("14:02");
    expect(formatDateTime(new Date("2026-12-16T08:32:00Z"))).toBe("16 Dec 2026, 14:02");
  });

  test("empty and unreadable input", () => {
    expect(formatDate(null)).toBe("");
    expect(formatDate("12/11/2026 maybe")).toBe("12/11/2026 maybe");
  });
});

describe("stays", () => {
  test("nights are midnights between the dates", () => {
    expect(nights("2026-12-12", "2026-12-16")).toBe(4);
    expect(nights("2026-12-12", "2026-12-12")).toBe(0);
  });

  test("always shown with dates", () => {
    expect(formatStay("2026-12-12", "2026-12-16")).toBe("12 to 16 Dec 2026, 4 nights");
    expect(formatStay("2026-11-30", "2026-12-01")).toBe("30 Nov to 1 Dec 2026, 1 night");
    expect(formatStay("2026-12-30", "2027-01-02")).toBe("30 Dec 2026 to 2 Jan 2027, 3 nights");
  });

  test("tampered dates (discharge before admission) are spelled out", () => {
    expect(formatStay("2026-10-17", "2026-10-15")).toBe("17 to 15 Oct 2026, discharge 2 days before admission");
  });

  test("missing discharge", () => {
    expect(formatStay("2026-12-12", null)).toBe("12 Dec 2026");
  });
});

test("formatRelative", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  expect(formatRelative(new Date("2026-12-23T09:59:48Z"), now)).toBe("12 s ago");
  expect(formatRelative(new Date("2026-12-23T09:56:00Z"), now)).toBe("4 min ago");
  expect(formatRelative(new Date("2026-12-23T07:00:00Z"), now)).toBe("3 h ago");
  expect(formatRelative(new Date("2026-12-20T07:00:00Z"), now)).toBe("20 Dec 2026");
});

test("parseInrInput", () => {
  expect(parseInrInput("1,00,000")).toBe(10_000_000);
  expect(parseInrInput("₹ 2500.50")).toBe(250_050);
  expect(parseInrInput("Rs. 500")).toBe(50_000);
  expect(parseInrInput("")).toBeNull();
  expect(parseInrInput("12abc")).toBeNull();
  expect(parseInrInput("-5")).toBeNull();
});

test("formatBytes", () => {
  expect(formatBytes(512)).toBe("512 B");
  expect(formatBytes(820 * 1024)).toBe("820 KB");
  expect(formatBytes(4.2 * 1024 * 1024)).toBe("4.2 MB");
});

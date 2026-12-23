import { describe, expect, test } from "bun:test";
import { claimChipLabel, claimChipTone, deriveClaimChip, type ClaimStatusInput } from "@/lib/claim-status";

const ready: ClaimStatusInput = { status: "ready", decision: "partial" };
const label = (c: ClaimStatusInput) => claimChipLabel(deriveClaimChip(c));

describe("deriveClaimChip", () => {
  test("pipeline states", () => {
    expect(label({ status: "queued" })).toBe("Queued");
    expect(label({ status: "processing", pages: { done: 7, total: 12 } })).toBe("Reading pages 7 of 12");
    expect(label({ status: "processing", progress: 40 })).toBe("Reading pages");
    expect(label({ status: "failed", error: "Timeout reading page 4\nstack…" })).toBe("Failed: Timeout reading page 4");
  });

  test("ready vs needs review", () => {
    expect(label(ready)).toBe("Ready for review");
    expect(label({ ...ready, decision: "query" })).toBe("Needs review");
    expect(label({ ...ready, hasHighFraud: true })).toBe("Needs review");
    expect(label({ ...ready, failedPages: 1 })).toBe("Needs review");
  });

  test("officer workflow states", () => {
    expect(label({ ...ready, workflowState: "awaiting_documents" })).toBe("Awaiting documents");
    expect(label({ ...ready, workflowState: "pending_signoff" })).toBe("Rejection pending sign-off");
    expect(label({ ...ready, workflowState: "pending_signoff", signoffReason: "approval_limit" })).toBe("Pending lead approval");
  });

  test("core states after a decision", () => {
    const decided = { ...ready, decidedAt: new Date() };
    expect(label(decided)).toBe("Decided, sending to core");
    expect(label({ ...decided, core: { status: "pending", attempts: 1, referenceNumber: null, reconciledAt: null, mismatch: false } })).toBe("Decided, sending to core");
    expect(label({ ...decided, core: { status: "pending", attempts: 2, referenceNumber: null, reconciledAt: null, mismatch: false } })).toBe("Core busy, retrying (attempt 2)");
    expect(label({ ...decided, core: { status: "submitted", attempts: 1, referenceNumber: "123456", reconciledAt: new Date(), mismatch: false } })).toBe("Confirmed by core, ref 123456");
    expect(label({ ...decided, core: { status: "submitted", attempts: 1, referenceNumber: "123456", reconciledAt: new Date(), mismatch: true } })).toBe("Core mismatch");
  });

  test("tones follow the spec's mapping", () => {
    expect(claimChipTone(deriveClaimChip(ready))).toBe("primary");
    expect(claimChipTone(deriveClaimChip({ ...ready, decision: "query" }))).toBe("warning");
    expect(claimChipTone(deriveClaimChip({ ...ready, workflowState: "pending_signoff" }))).toBe("destructive-outline");
    expect(claimChipTone(deriveClaimChip({ status: "failed" }))).toBe("destructive");
  });
});

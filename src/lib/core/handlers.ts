import { enqueue, registerHandler } from "@/lib/queue";
import { pushDecision, reconcile } from "@/lib/core/push";

// The core shows DECIDED within a few seconds in the sandbox; the delay leaves room for a slower production core.
export const RECONCILE_DELAY_MS = 60_000;

registerHandler("core.push", async ({ claimId }) => {
  if (!claimId) throw new Error("core.push needs a claim");
  const result = await pushDecision(claimId);
  if (result.ok) await enqueue("core.reconcile", { claimId, delayMs: RECONCILE_DELAY_MS });
});

registerHandler("core.reconcile", async ({ claimId }) => {
  if (!claimId) throw new Error("core.reconcile needs a claim");
  await reconcile(claimId);
});

import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

// Audit events and officer actions block claim deletion (ON DELETE RESTRICT, append-only triggers).
// Claims without them are deleted. For the others, everything but the claim row and its audit history
// is removed, so leftover bills cannot match later claims as cross-claim duplicates.
export async function cleanupTestClaims(where: Prisma.ClaimWhereInput) {
  await db.claim.deleteMany({ where: { AND: [where, { auditEvents: { none: {} } }, { officerActions: { none: {} } }] } });
  const kept = (await db.claim.findMany({ where, select: { id: true } })).map((c) => c.id);
  if (kept.length === 0) return;
  const byClaim = { where: { claimId: { in: kept } } };
  await db.$transaction([
    db.extractedField.deleteMany(byClaim),
    db.lineItem.deleteMany(byClaim),
    db.fraudSignal.deleteMany(byClaim),
    db.adjudication.deleteMany(byClaim),
    db.coreSubmission.deleteMany(byClaim),
    db.llmCall.deleteMany(byClaim),
    db.job.deleteMany(byClaim),
    db.document.deleteMany(byClaim),
    db.page.deleteMany(byClaim),
    db.claim.updateMany({ where: { id: { in: kept } }, data: { totalBilledPaise: null } }),
  ]);
}

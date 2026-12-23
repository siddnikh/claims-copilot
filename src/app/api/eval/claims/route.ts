import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { stripQuery } from "@/lib/redact";
import { enqueue } from "@/lib/queue";
import { disallowedFiles, evalHookEnabled, resetOnNewSubmission, statusUrl, submissionHash } from "@/lib/evals/hook";
import "@/lib/pipeline";

const Body = z.object({
  claim_id: z.string().min(1).max(256),
  policy_number: z.string().min(1).max(256),
  files: z.array(z.url()).min(1),
  network: z.boolean().default(true),
});

type Submission = z.infer<typeof Body>;

const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

async function createClaim(s: Submission, hash: string) {
  try {
    const claim = await db.claim.create({
      data: { externalId: s.claim_id, policyNumber: s.policy_number, network: s.network, source: "eval", submissionHash: hash },
    });
    await audit(claim.id, "system", "claim.received", { source: "eval", files: s.files.map(stripQuery), network: s.network });
    await enqueue("claim.ingest", { claimId: claim.id, payload: { files: s.files } });
    return claim;
  } catch (err) {
    // A concurrent first POST for the same claim_id won the insert; answer with its claim.
    if (isUniqueViolation(err)) return null;
    throw err;
  }
}

// Resetting keeps the claim row, so its audit history survives.
async function resubmit(claimId: string, s: Submission, hash: string, reason: "failed" | "new_submission") {
  await db.$transaction([
    db.document.deleteMany({ where: { claimId } }),
    db.job.deleteMany({ where: { claimId } }),
    db.claim.update({
      where: { id: claimId },
      data: {
        policyNumber: s.policy_number,
        network: s.network,
        submissionHash: hash,
        status: "queued",
        stage: "queued",
        progress: 0,
        error: null,
      },
    }),
  ]);
  const payload = { source: "eval", files: s.files.map(stripQuery), network: s.network, ...(reason === "failed" ? {} : { reason }) };
  await audit(claimId, "system", "claim.resubmitted", payload);
  await enqueue("claim.ingest", { claimId, payload: { files: s.files } });
}

export async function POST(request: Request) {
  if (!evalHookEnabled()) return new Response("Not found", { status: 404 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: z.treeifyError(parsed.error) }, { status: 400 });
  const submission = parsed.data;
  if (disallowedFiles(submission.files).length) {
    return Response.json({ error: { errors: ["file host not allowed"] } }, { status: 400 });
  }
  const hash = submissionHash(submission);

  let claim = await db.claim.findUnique({ where: { externalId: submission.claim_id } });
  if (!claim) {
    claim = (await createClaim(submission, hash)) ?? (await db.claim.findUniqueOrThrow({ where: { externalId: submission.claim_id } }));
  } else if (claim.status === "failed") {
    await resubmit(claim.id, submission, hash, "failed");
  } else if (resetOnNewSubmission() && claim.submissionHash !== hash) {
    // Latest submission wins, so a claim id seeded earlier with other files cannot answer for this one.
    await resubmit(claim.id, submission, hash, "new_submission");
  }

  return Response.json(
    { status_url: statusUrl({ id: claim.id, externalId: submission.claim_id }, request.url), claim_id: submission.claim_id, id: claim.id },
    { status: 202 },
  );
}

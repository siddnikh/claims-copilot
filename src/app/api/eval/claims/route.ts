import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { enqueue } from "@/lib/queue";
import { evalHookEnabled } from "@/lib/evals/hook";
import "@/lib/pipeline";

const Body = z.object({
  claim_id: z.string().min(1),
  policy_number: z.string().min(1),
  files: z.array(z.url()).min(1),
  network: z.boolean().default(true),
});

export async function POST(request: Request) {
  if (!evalHookEnabled()) return new Response("Not found", { status: 404 });
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: z.treeifyError(parsed.error) }, { status: 400 });
  const { claim_id, policy_number, files, network } = parsed.data;

  const existing = await db.claim.findUnique({ where: { externalId: claim_id } });
  let claimId = existing?.id;
  if (!existing || existing.status === "failed") {
    if (existing) await db.claim.delete({ where: { id: existing.id } });
    const claim = await db.claim.create({
      data: { externalId: claim_id, policyNumber: policy_number, network, source: "eval" },
    });
    claimId = claim.id;
    await audit(claimId, "system", "claim.received", { source: "eval", files, network });
    await enqueue("claim.ingest", { claimId, payload: { files } });
  }

  const statusUrl = new URL(`/api/eval/claims/${encodeURIComponent(claim_id)}`, request.url).toString();
  return Response.json({ status_url: statusUrl, claim_id, id: claimId }, { status: 202 });
}

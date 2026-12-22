import { runJob } from "@/lib/queue";
import { verifyQstash } from "@/lib/queue/verify";
import "@/lib/pipeline";

export const maxDuration = 300;

export async function POST(request: Request) {
  const body = await request.text();
  if (!(await verifyQstash(request, body))) return new Response("invalid signature", { status: 401 });
  const { jobId } = JSON.parse(body) as { jobId: string };
  const result = await runJob(jobId);
  return Response.json({ jobId, result });
}

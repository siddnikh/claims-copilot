import { runJob } from "@/lib/queue";
import { jobRoutesEnabled, RunJobBody, verifyQstash } from "@/lib/queue/verify";
import "@/lib/pipeline";

// Keep equal to JOB_MAX_DURATION_MS in src/lib/queue/index.ts; the job lock is sized from it.
export const maxDuration = 300;

export async function POST(request: Request) {
  if (!jobRoutesEnabled()) return new Response("Not found", { status: 404 });
  const body = await request.text();
  if (!(await verifyQstash(request, body, "/api/jobs/run"))) return new Response("invalid signature", { status: 401 });
  let parsed;
  try {
    parsed = RunJobBody.safeParse(JSON.parse(body));
  } catch {
    parsed = null;
  }
  if (!parsed?.success) return new Response("invalid body", { status: 400 });
  const { jobId } = parsed.data;
  const result = await runJob(jobId);
  return Response.json({ jobId, result });
}

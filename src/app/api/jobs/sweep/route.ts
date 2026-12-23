import { sweep } from "@/lib/queue";
import { jobRoutesEnabled, verifyQstash } from "@/lib/queue/verify";
import "@/lib/pipeline";

// Exhausted jobs run their give-up hook inside the sweep, which can call the database per claim.
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!jobRoutesEnabled()) return new Response("Not found", { status: 404 });
  const body = await request.text();
  if (!(await verifyQstash(request, body, "/api/jobs/sweep"))) return new Response("invalid signature", { status: 401 });
  return Response.json({ redispatched: await sweep() });
}

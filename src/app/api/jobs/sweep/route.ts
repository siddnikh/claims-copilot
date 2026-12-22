import { sweep } from "@/lib/queue";
import { verifyQstash } from "@/lib/queue/verify";
import "@/lib/pipeline";

export async function POST(request: Request) {
  const body = await request.text();
  if (!(await verifyQstash(request, body))) return new Response("invalid signature", { status: 401 });
  return Response.json({ redispatched: await sweep() });
}

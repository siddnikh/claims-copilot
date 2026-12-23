import { authorize } from "@/lib/auth/dal";
import { fail, ok } from "@/lib/http";
import { isMemberKey, memberLabel, memberRows, parseMetricsQuery } from "@/lib/metrics";
import { getMetrics, officerNames, scopeQuery } from "@/lib/metrics-store";

// GET ?range=7d&officer=&plan=        -> the metrics (without claim lists)
// GET ?...&metric=over_limit          -> the exact claims behind that number
export async function GET(request: Request) {
  const auth = await authorize(request, { capability: "metrics.own" });
  if (auth.response) return auth.response;
  const params = new URL(request.url).searchParams;
  const query = scopeQuery(parseMetricsQuery(params), auth.user);
  const now = new Date();
  const result = await getMetrics(query, now);

  const metric = params.get("metric");
  if (metric !== null) {
    if (!isMemberKey(metric)) return fail(400, "Unknown metric.");
    if (!query.team && (metric === "planted" || metric.startsWith("officer:"))) return fail(403, "Your role does not allow this.");
    const names = await officerNames();
    return ok({ metric, label: memberLabel(metric, (id) => names.get(id) ?? "unknown officer"), claims: memberRows(result, metric, now) });
  }
  const { members: _members, ...metrics } = result.metrics;
  void _members;
  if (!query.team) metrics.officers = metrics.officers.map((o) => ({ ...o, plantedSeeded: 0, plantedCaught: 0 }));
  return ok({ metrics });
}

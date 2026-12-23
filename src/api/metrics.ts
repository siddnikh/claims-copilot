import { apiRequest } from "@/api/client";
import type { MetricClaimRow, Metrics, MetricsQuery } from "@/lib/metrics";
import { metricsSearch } from "@/lib/metrics";

export function getMetrics(query: MetricsQuery) {
  return apiRequest<{ metrics: Omit<Metrics, "members"> }>(`/api/metrics?${metricsSearch(query)}`);
}

// The exact claims behind one number, e.g. metric "over_limit" or "ageing:over".
export function getMetricClaims(query: MetricsQuery, metric: string) {
  return apiRequest<{ metric: string; label: string; claims: MetricClaimRow[] }>(`/api/metrics?${metricsSearch(query, { metric })}`);
}

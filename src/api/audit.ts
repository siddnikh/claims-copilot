import { apiRequest } from "@/api/client";
import type { AuditQuery, AuditRow } from "@/lib/audit-log";
import { auditSearch } from "@/lib/audit-log";

export function listAuditEvents(query: AuditQuery) {
  return apiRequest<{ rows: AuditRow[]; nextCursor: number | null }>(`/api/audit?${auditSearch(query)}`);
}

// A plain link target, so the browser downloads the file; the export itself is audited server-side.
export const auditCsvHref = (query: AuditQuery) => `/api/audit?${auditSearch({ ...query, cursor: undefined }, { format: "csv" })}`;

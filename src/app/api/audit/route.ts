import { actorFor, authorize } from "@/lib/auth/dal";
import { audit } from "@/lib/audit";
import { ok } from "@/lib/http";
import { AUDIT_CSV_MAX_ROWS, auditCsv, auditSearch, parseAuditQuery } from "@/lib/audit-log";
import { listAuditRows } from "@/lib/audit-store";

// GET ?actor=&type=&claim=&from=&to=&cursor=   -> one page, newest first
// GET ?...&format=csv                          -> the whole filtered set (up to 10,000 rows); the export is itself audited
export async function GET(request: Request) {
  const auth = await authorize(request, { capability: "audit.view" });
  if (auth.response) return auth.response;
  const params = new URL(request.url).searchParams;
  const query = parseAuditQuery(params);

  if (params.get("format") !== "csv") return ok(await listAuditRows(query));

  const filters = { ...query, cursor: undefined };
  const { rows, nextCursor } = await listAuditRows(filters, AUDIT_CSV_MAX_ROWS);
  const truncated = nextCursor !== null;
  await audit(null, actorFor(auth.user), "audit.exported", { filters: auditSearch(filters), rows: rows.length, truncated });
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(auditCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-log-${stamp}.csv"`,
      "Cache-Control": "no-store",
      ...(truncated ? { "X-Truncated": `first ${AUDIT_CSV_MAX_ROWS} rows; narrow the filters for the rest` } : {}),
    },
  });
}

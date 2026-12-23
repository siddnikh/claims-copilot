import { formatInr } from "@/lib/money";

// Client-safe helpers for the audit log page, its API and CSV export. Database access is in audit-store.ts.

export type AuditQuery = { actor?: string; type?: string; claim?: string; from?: string; to?: string; cursor?: number };

export type AuditRow = {
  id: string;
  seq: number;
  createdAt: string;
  actor: string;
  actorName: string;
  type: string;
  sentence: string;
  claimId: string | null;
  claimRef: string | null;
  payload: unknown;
  hash: string | null;
};

export const AUDIT_PAGE_SIZE = 50;
export const AUDIT_CSV_MAX_ROWS = 10_000;

// Groups end in "." and match every type that starts with them.
export const AUDIT_TYPE_GROUPS = [
  { value: "claim.", label: "Claims and documents" },
  { value: "officer.", label: "Officer decisions" },
  { value: "core.", label: "Core system" },
  { value: "chat.", label: "Claim chat" },
  { value: "page.", label: "Page reading" },
  { value: "job.", label: "Background jobs" },
  { value: "auth.", label: "Sign-in and sessions" },
  { value: "user.", label: "User accounts" },
  { value: "audit.", label: "Audit log exports" },
] as const;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ACTOR = /^(system|llm|core|officer:[\w-]{1,64})$/;
const TYPE = /^[a-z_]{1,32}(\.[a-z_.]{0,64})?$/;
const CLAIM = /^[\w-]{1,64}$/;

type RawParams = Record<string, string | string[] | undefined> | URLSearchParams;

export function parseAuditQuery(params: RawParams): AuditQuery {
  const get = (k: string) => {
    const v = params instanceof URLSearchParams ? params.get(k) : params[k];
    const s = Array.isArray(v) ? v[0] : v;
    return s?.trim() || undefined;
  };
  const pick = (k: string, re: RegExp) => {
    const v = get(k);
    return v && re.test(v) ? v : undefined;
  };
  const cursor = Number(get("cursor"));
  return {
    actor: pick("actor", ACTOR),
    type: pick("type", TYPE),
    claim: pick("claim", CLAIM),
    from: pick("from", ISO_DAY),
    to: pick("to", ISO_DAY),
    cursor: Number.isInteger(cursor) && cursor > 0 ? cursor : undefined,
  };
}

export function auditSearch(q: AuditQuery, extra: Record<string, string> = {}): string {
  const p = new URLSearchParams();
  for (const k of ["actor", "type", "claim", "from", "to"] as const) if (q[k]) p.set(k, q[k] as string);
  if (q.cursor) p.set("cursor", String(q.cursor));
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p.toString();
}

export function actorLabel(actor: string, names: ReadonlyMap<string, string>): string {
  if (actor === "system") return "System";
  if (actor === "llm") return "Model";
  if (actor === "core") return "Core system";
  if (actor.startsWith("officer:")) return names.get(actor.slice(8)) ?? "Unknown user";
  return actor;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : null);
const money = (v: unknown) => (typeof v === "number" ? formatInr(v) : null);

const DECISION: Record<string, string> = { approve: "approve", partial: "partial payment", reject: "reject", query: "query" };

function humanize(type: string) {
  const s = type.replace(/[._]/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// One plain sentence per event; unknown types fall back to their name, never to nothing.
export function auditSentence(type: string, payload: unknown): string {
  const p = obj(payload);
  switch (type) {
    case "claim.received": {
      const files = Array.isArray(p.files) ? p.files.length : null;
      return files === null ? "Claim received" : `Claim received with ${files} ${files === 1 ? "file" : "files"}`;
    }
    case "claim.resubmitted":
      return "Claim resubmitted; it will be read again";
    case "claim.files_ingested":
      return "Files stored and split into pages";
    case "claim.file_failed":
      return `A file could not be read in${str(p.reason) ? `: ${str(p.reason)}` : ""}`;
    case "claim.adjudicated": {
      const d = str(p.decision);
      const amount = money(p.payablePaise);
      return `Copilot proposed ${d ? (DECISION[d] ?? d) : "a decision"}${amount ? `, payable ${amount}` : ""}`;
    }
    case "claim.opened":
      return "Opened the claim";
    case "page.extract_failed":
      return "A page could not be read";
    case "core.policy_fetched":
      return "Member record fetched from the core system";
    case "core.policy_fault":
      return `Core system could not return the policy${str(p.code) ? ` (${str(p.code)})` : ""}`;
    case "core.policy_prefetch_failed":
      return "Early policy lookup failed; it is retried at adjudication";
    case "core.submitted":
      return `Decision sent to the core system${str(p.referenceNumber) ? `, reference ${str(p.referenceNumber)}` : ""}`;
    case "core.submit_failed":
      return p.permanent ? "Core system rejected the decision" : "Sending the decision to the core failed; it will retry";
    case "core.reconciled":
      return "Core system confirmed the decision";
    case "core.mismatch":
      return "Core system's record differs from the decision sent";
    case "chat.asked": {
      const q = str(p.question);
      const short = q && q.length > 80 ? `${q.slice(0, 79)}…` : q;
      return `Asked the claim chat${short ? `: "${short}"` : ""}${p.refused ? " (no source found)" : ""}`;
    }
    case "job.dead":
      return `A background job gave up${str(p.kind) ? ` (${str(p.kind)})` : ""}`;
    case "auth.signed_in":
      return "Signed in";
    case "auth.signed_out":
      return `Signed out${str(p.reason) && p.reason !== "user" ? ` (${str(p.reason)})` : ""}`;
    case "auth.failed":
      return `Failed sign-in${str(p.email) ? ` for ${str(p.email)}` : ""}`;
    case "auth.password_changed":
      return "Changed their password";
    case "auth.invite_accepted":
      return "Accepted an invite and set a password";
    case "user.invited":
      return `Invited ${str(p.email) ?? "a user"}${str(p.role) ? ` as ${str(p.role)?.replace("_", " ")}` : ""}`;
    case "user.invite_reissued":
      return `Sent a new invite link to ${str(p.email) ?? "a user"}`;
    case "user.updated":
      return "Changed a user's details";
    case "user.deactivated":
      return "Deactivated a user";
    case "user.reactivated":
      return "Reactivated a user";
    case "audit.exported":
      return `Exported ${typeof p.rows === "number" ? `${p.rows} rows of ` : ""}the audit log as CSV`;
    default:
      return humanize(type);
  }
}

// Cells starting with = + - @ (or a tab/CR) are run as formulas by spreadsheet apps.
function csvCell(v: unknown): string {
  let s = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const AUDIT_CSV_HEADER = ["seq", "time_utc", "actor", "actor_name", "type", "event", "claim_reference", "claim_id", "payload", "hash"];

export function auditCsv(rows: AuditRow[]): string {
  const lines = [AUDIT_CSV_HEADER.join(",")];
  for (const r of rows) {
    lines.push([r.seq, r.createdAt, r.actor, r.actorName, r.type, r.sentence, r.claimRef, r.claimId, r.payload, r.hash].map(csvCell).join(","));
  }
  return `${lines.join("\r\n")}\r\n`;
}

import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

export type Actor = "system" | "llm" | "core" | `officer:${string}`;

// seq, prevHash and hash are set by a BEFORE INSERT trigger, so every writer (this helper, raw SQL,
// another service) joins the chain. Rows can never be updated or deleted afterwards.
export async function audit(claimId: string | null, actor: Actor, type: string, payload: Prisma.InputJsonValue = {}) {
  await db.auditEvent.create({ data: { claimId, actor, type, payload } });
}

type ChainRow = {
  seq: number;
  id: string;
  claimId: string | null;
  actor: string;
  type: string;
  payload: string;
  created: string;
  prevHash: string | null;
  hash: string | null;
};

export type ChainProblem = { seq: number; id: string; problem: string };
export type ChainHead = { seq: number; hash: string };
export type ChainReport = { ok: boolean; rows: number; head: ChainHead | null; problems: ChainProblem[] };

type RawClient = Pick<Prisma.TransactionClient, "$queryRaw">;

const field = (v: string | null) => (v === null ? "-" : `${Buffer.byteLength(v, "utf8")}:${v}`);

// Recomputed here, not by calling the database's audit_event_hash(), so a replaced function cannot
// vouch for itself. The encoding must match prisma/migrations/*_audit_append_only.
export function auditRowHash(row: Omit<ChainRow, "seq" | "hash">): string {
  const input = [row.prevHash, row.id, row.claimId, row.actor, row.type, row.payload, row.created].map(field).join("");
  return createHash("sha256").update(input, "utf8").digest("hex");
}

const MAX_PROBLEMS = 50;

// Walks the whole table in seq order. `anchor` is a head exported earlier (outside the database):
// it catches a rewrite that recomputed every hash after the anchored row, or a truncated tail.
export async function verifyAuditChain(opts: { client?: RawClient; anchor?: ChainHead; batchSize?: number } = {}): Promise<ChainReport> {
  const client = opts.client ?? db;
  const batchSize = opts.batchSize ?? 1000;
  const problems: ChainProblem[] = [];
  const report = (seq: number, id: string, problem: string) => {
    if (problems.length < MAX_PROBLEMS) problems.push({ seq, id, problem });
  };

  let rows = 0;
  let prev: ChainRow | null = null;
  let anchorSeen = false;
  for (;;) {
    const after: number = prev?.seq ?? 0;
    const batch: ChainRow[] = await client.$queryRaw<ChainRow[]>`
      SELECT "seq", "id", "claimId", "actor", "type", "payload"::text AS "payload",
             to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS "created", "prevHash", "hash"
      FROM "AuditEvent" WHERE "seq" > ${after} ORDER BY "seq" LIMIT ${batchSize}`;
    for (const row of batch) {
      rows++;
      const expectedPrev = prev?.hash ?? null;
      if (row.hash === null) report(row.seq, row.id, "missing hash");
      else if (auditRowHash(row) !== row.hash) report(row.seq, row.id, "hash does not match row contents");
      if (row.prevHash !== expectedPrev) {
        report(row.seq, row.id, prev ? `prevHash does not link to seq ${prev.seq}` : "first row has a prevHash: earlier rows are missing");
      }
      if (opts.anchor && row.seq === opts.anchor.seq) {
        anchorSeen = true;
        if (row.hash !== opts.anchor.hash) report(row.seq, row.id, "hash differs from the exported anchor");
      }
      prev = row;
    }
    if (batch.length < batchSize) break;
  }
  if (opts.anchor && !anchorSeen) report(opts.anchor.seq, "-", "anchored row is missing");

  return { ok: problems.length === 0, rows, head: prev?.hash ? { seq: prev.seq, hash: prev.hash } : null, problems };
}

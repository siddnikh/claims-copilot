-- Audit integrity: audit and officer rows survive claim deletion, AuditEvent is append-only at the
-- database level, and every row carries a sha256 hash chained to the previous row.

-- DropForeignKey
ALTER TABLE "AuditEvent" DROP CONSTRAINT "AuditEvent_claimId_fkey";

-- DropForeignKey
ALTER TABLE "OfficerAction" DROP CONSTRAINT "OfficerAction_claimId_fkey";

-- AlterTable
ALTER TABLE "AuditEvent" ADD COLUMN     "hash" TEXT,
ADD COLUMN     "prevHash" TEXT,
ADD COLUMN     "seq" SERIAL NOT NULL;

-- Existing rows get seq in the order they were written, so the backfilled chain follows history.
UPDATE "AuditEvent" a SET "seq" = o.rn
FROM (SELECT "id", row_number() OVER (ORDER BY "createdAt", "id") AS rn FROM "AuditEvent") o
WHERE a."id" = o."id";
SELECT setval(pg_get_serial_sequence('"AuditEvent"', 'seq'), COALESCE((SELECT max("seq") FROM "AuditEvent"), 0) + 1, false);

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvent_seq_key" ON "AuditEvent"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "AuditEvent_hash_key" ON "AuditEvent"("hash");

-- AddForeignKey
ALTER TABLE "OfficerAction" ADD CONSTRAINT "OfficerAction_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "Claim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hash input: each field as "<utf8 byte length>:<value>" ("-" for NULL), so no separator can be
-- forged inside a value. scripts/verify-audit-chain.ts recomputes the same encoding in TypeScript.
CREATE FUNCTION audit_event_field(v text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN v IS NULL THEN '-' ELSE octet_length(v)::text || ':' || v END
$$;

CREATE FUNCTION audit_event_hash(prev text, id text, claim_id text, actor text, type text, payload jsonb, created_at timestamp)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(
    audit_event_field(prev) || audit_event_field(id) || audit_event_field(claim_id) || audit_event_field(actor) ||
    audit_event_field(type) || audit_event_field(payload::text) ||
    audit_event_field(to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS')),
    'UTF8')), 'hex')
$$;

-- Chain the rows written before this migration.
DO $$
DECLARE
  r record;
  prev text := NULL;
BEGIN
  FOR r IN SELECT * FROM "AuditEvent" ORDER BY "seq" LOOP
    UPDATE "AuditEvent"
      SET "prevHash" = prev, "hash" = audit_event_hash(prev, r."id", r."claimId", r."actor", r."type", r."payload", r."createdAt")
      WHERE "id" = r."id"
      RETURNING "hash" INTO prev;
  END LOOP;
END $$;

-- Writers are serialised by a transaction-scoped advisory lock. seq is drawn after the lock, so seq
-- order is chain order even when two inserts start together. Assumes READ COMMITTED (the default):
-- the SELECT then sees the previous writer's committed row.
CREATE FUNCTION audit_event_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  prev text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('AuditEvent.chain'));
  SELECT "hash" INTO prev FROM "AuditEvent" ORDER BY "seq" DESC LIMIT 1;
  NEW."seq" := nextval(pg_get_serial_sequence('"AuditEvent"', 'seq'));
  NEW."prevHash" := prev;
  NEW."hash" := audit_event_hash(prev, NEW."id", NEW."claimId", NEW."actor", NEW."type", NEW."payload", NEW."createdAt");
  RETURN NEW;
END $$;

CREATE TRIGGER audit_event_chain BEFORE INSERT ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION audit_event_chain();

CREATE FUNCTION audit_event_reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AuditEvent is append-only: % is not allowed', TG_OP USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_event_no_update_delete BEFORE UPDATE OR DELETE ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION audit_event_reject_change();
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON "AuditEvent" FOR EACH STATEMENT EXECUTE FUNCTION audit_event_reject_change();

-- Runtime role. The table owner can still disable the triggers above, so the app and job worker
-- should connect as claims_app (INSERT and SELECT only on AuditEvent) and migrations as the owner.
-- Managed Postgres may refuse CREATE ROLE to the migration user; the migration then continues and
-- the role is set up by hand (docs/data-residency.md, section 5).
DO $$
DECLARE
  s text := quote_ident(current_schema());
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'claims_app') THEN
    CREATE ROLE claims_app NOLOGIN;
  END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA %s TO claims_app', s);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %s TO claims_app', s);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %s TO claims_app', s);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %s GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO claims_app', s);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %s GRANT USAGE, SELECT ON SEQUENCES TO claims_app', s);
  REVOKE UPDATE, DELETE, TRUNCATE ON "AuditEvent" FROM claims_app;
  REVOKE ALL ON "_prisma_migrations" FROM claims_app;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'claims_app role not configured (%); set it up by hand', SQLERRM;
END $$;

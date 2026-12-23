// Verifies the AuditEvent hash chain in the database from DATABASE_URL.
//   bun scripts/verify-audit-chain.ts                      walk every row, print the head
//   bun scripts/verify-audit-chain.ts --anchor 1234:ab12…  also check a head exported earlier
//   bun scripts/verify-audit-chain.ts --json               machine-readable report
// Export the printed head somewhere outside this database (daily): an operator who can disable
// the triggers can also rewrite every hash, and only an outside copy of the head catches that.
// Exit code 0 when the chain is intact, 1 when any row fails.
import { verifyAuditChain, type ChainHead } from "@/lib/audit";
import { db } from "@/lib/db";

function parseAnchor(): ChainHead | undefined {
  const i = process.argv.indexOf("--anchor");
  if (i === -1) return undefined;
  const [seq, hash] = (process.argv[i + 1] ?? "").split(":");
  if (!/^\d+$/.test(seq ?? "") || !/^[0-9a-f]{64}$/.test(hash ?? "")) {
    console.error("--anchor expects <seq>:<sha256 hex>, as printed by a previous run");
    process.exit(2);
  }
  return { seq: Number(seq), hash };
}

const report = await verifyAuditChain({ anchor: parseAnchor() });
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`rows checked: ${report.rows}`);
  console.log(`head: ${report.head ? `${report.head.seq}:${report.head.hash}` : "(empty)"}`);
  for (const p of report.problems) console.log(`FAIL seq ${p.seq} (${p.id}): ${p.problem}`);
  console.log(report.ok ? "chain OK" : `chain BROKEN: ${report.problems.length} problem(s)`);
}
await db.$disconnect();
process.exit(report.ok ? 0 : 1);

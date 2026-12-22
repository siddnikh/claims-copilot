// Live smoke test against the core SOAP sandbox (CORE_SOAP_URL from .env).
//   bun scripts/core-smoke.ts           login, GetPolicy, GetClaimStatus for an unknown claim
//   bun scripts/core-smoke.ts --submit  also SubmitClaimDecision for a SMOKE- claim, then its status
// The submit uses a fixed ClaimId and RequestId, so re-running it returns the first result
// instead of creating another submission in the sandbox.
import { CoreFault, configureCore, coreSessionStats, getClaimStatus, getPolicy, submitDecision } from "@/lib/core";

const SMOKE_CLAIM_ID = "SMOKE-CC-0001";
const SMOKE_REQUEST_ID = "smoke-cc-0001-v1";
const verbose = process.argv.includes("--raw");
const doSubmit = process.argv.includes("--submit");

const loggingFetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const started = Date.now();
    const res = await fetch(input, init);
    const body = await res.clone().text();
    const op = String((init?.headers as Record<string, string>)?.SOAPAction ?? "").split("/").pop()?.replace(/"/g, "");
    console.log(`  <- ${op} HTTP ${res.status} in ${Date.now() - started} ms${verbose ? `\n     ${body}` : ""}`);
    return res;
}) as typeof fetch;

configureCore({ fetch: loggingFetch });

async function step(name: string, fn: () => Promise<unknown>) {
  console.log(`\n== ${name}`);
  const started = Date.now();
  try {
    const result = await fn();
    console.log(`  OK in ${Date.now() - started} ms:`, JSON.stringify(result));
    return true;
  } catch (err) {
    const detail = err instanceof CoreFault ? `${err.code} (${err.faultstring})` : (err as Error).message;
    console.log(`  FAILED in ${Date.now() - started} ms: ${detail}`);
    return false;
  }
}

console.log(`core: ${process.env.CORE_SOAP_URL}`);
let ok = true;
ok = (await step("GetPolicy STH2400074 (logs in first)", () => getPolicy("STH2400074"))) && ok;
ok = (await step("GetPolicy NOPE0000 (expect POLICY_NOT_FOUND)", () => getPolicy("NOPE0000"))) === false && ok;
ok = (await step("GetClaimStatus UNKNOWN-CLAIM-0001", () => getClaimStatus("UNKNOWN-CLAIM-0001"))) && ok;
if (doSubmit) {
  ok =
    (await step(`SubmitClaimDecision ${SMOKE_CLAIM_ID}`, () =>
      submitDecision({ claimId: SMOKE_CLAIM_ID, decision: "partial", payablePaise: 1234550, remarks: "Smoke test <&> partial", requestId: SMOKE_REQUEST_ID }),
    )) && ok;
  ok = (await step(`GetClaimStatus ${SMOKE_CLAIM_ID}`, () => getClaimStatus(SMOKE_CLAIM_ID))) && ok;
}
console.log(`\nlogins: ${coreSessionStats().logins}`);
console.log(ok ? "SMOKE OK" : "SMOKE FAILED");
process.exit(ok ? 0 : 1);

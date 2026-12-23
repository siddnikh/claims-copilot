# Backend

## Stack
- Next.js route handlers on Vercel functions (region bom1, Mumbai).
- Postgres via Prisma 7 with the `@prisma/adapter-pg` driver adapter. Client generated to `src/generated/prisma` (gitignored; `make db` regenerates it).
- Anthropic API (`@anthropic-ai/sdk`) for page reading and clause interpretation.

## Pipeline
`claim.ingest` (download files, store bytes in Postgres, split into pages) → one `page.extract` job per page (vision model: classify + extract) → `claim.adjudicate` (core GetPolicy, merge facts, fraud checks, rules engine) → claim `ready`. `core.push` and `core.reconcile` send officer decisions to the SOAP core.
- Handlers: `src/lib/pipeline/index.ts`; adjudication orchestration: `src/lib/pipeline/process.ts`.
- Module contracts (types in `src/lib/types.ts`): `src/lib/extraction` (extractPage, mergeFacts), `src/lib/core` (SOAP adapter), `src/lib/fraud` (detectFraud), `src/lib/adjudication` (adjudicate).

## Queue
- `src/lib/queue`: Postgres `Job` table holds status, attempts, backoff, errors. Jobs are idempotent and claimed with a conditional update.
- Production: QStash delivers `{jobId}` to `POST /api/jobs/run` (signature verified). A QStash schedule calls `POST /api/jobs/sweep` every minute to re-dispatch lost jobs.
- Local (no `QSTASH_TOKEN`): jobs run in-process via `setTimeout` in the dev server.

## Data model
Money is integer paise. Claim (externalId = the client's claim id), Document (raw bytes, sha256), Page (docType, extraction JSON), ExtractedField (value + source page), LineItem (billed, payable, reason, clauses), Adjudication (versioned result with steps and citations), FraudSignal, OfficerAction (overrides with reason), AuditEvent (append-only), Job, CoreSubmission (requestId for idempotency), LlmCall (tokens, cost, latency per step).

## Eval hook
`POST /api/eval/claims` and `GET /api/eval/claims/:claim_id`, enabled only when `EVAL_HOOK_ENABLED=true`. The response shape is fixed by the graders: see `src/lib/evals/hook.ts`. Never change its field names.

## Evals
`make eval-fake` (offline, CI), `make eval ARGS=--yes` (live Claude extraction) and `bun scripts/eval.ts --url <base> --yes` (through the hook). Code in `src/lib/evals/`, cases in `data/gold/` plus `evals/cases/*.json`, results in `evals/results/`. See `evals/README.md`.

## Core system (SOAP)
`CORE_SOAP_URL` (POST SOAP 1.1 to `/core`, header SOAPAction `"http://starrhealth.example/core/v1/<Op>"`). Operations: Login, GetPolicy, SubmitClaimDecision (RequestId makes it idempotent), GetClaimStatus. Faults: SESSION_EXPIRED, POLICY_NOT_FOUND, INVALID_REQUEST, SYSTEM_BUSY. Sessions last 5 minutes or 25 calls, and also expire early at random. Responses take 2 to 6 s.

## Ground truth
- `data/gold/gold_set_20.json`: expected outcomes for CLM001 to CLM020.
- `data/gold/annotations/CLMxxx.json`: hand annotations of every page and line item, with the arithmetic reproducing each gold payable exactly.
- `data/gold/FINDINGS_*.md`: inferred adjudication conventions and fraud patterns.
- `data/fixtures/members.json`: GetPolicy results for all 60 claims.
- `data/policies/*.txt`: policy wordings (Smart, Family, Senior).

## Integrations (env var names)
DATABASE_URL, ANTHROPIC_API_KEY, CORE_SOAP_URL, CORE_USERNAME, CORE_PASSWORD, QSTASH_TOKEN, QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY, APP_BASE_URL, EVAL_HOOK_ENABLED, SESSION_SECRET. Every variable, including the optional ones (inference residency, extraction effort, eval hook protections), is listed with a comment in `.env.example`; on-prem values are in `.env.onprem.example`.

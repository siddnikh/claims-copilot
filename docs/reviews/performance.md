# Performance, latency, cost and reliability review: claims-copilot

Reviewer scope: end-to-end latency, LLM cost per claim, database and queue behaviour, serverless limits, retry behaviour against the flaky SOAP core. No repo files were edited. Everything marked "measured" was run locally on 2026-12-23; everything marked "estimated" is arithmetic from published limits and prices, because there is no Anthropic API key and live extraction could not run.

## Summary

The pipeline shape is right: one vision call per page, pages in parallel, deterministic rules, Postgres-backed jobs. The real data is small (measured: 60 claims, 4.8 pages per claim on average, at most 6; every PDF is a single scanned page of about 232 KB; photos about 160 KB). So the problems are not volume. They come down to four things:

1. **Two reliability bugs can stall or fail a claim outright.** The 32k-token retry path always throws inside the SDK before any request is sent (measured). A job killed by the Vercel 300 s limit is re-claimed forever, because the attempt cap is only checked in the `catch` path. A bad policy number turns a claim into `failed` after four pointless retries, where the architecture says it should go to `query`.
2. **Output tokens dominate both cost and latency.** At `medium` effort with adaptive thinking, an estimated 60-85% of the cost per page is output (thinking plus JSON), and thinking time is most of the wall-clock time. Estimated cost: **$0.19-0.48 per claim, about ₹17-42** at ₹88/USD. Running `low` effort first and re-reading at `medium` only when the code's own line-sum check fails should cut output roughly in half, with no model change.
3. **The SOAP core sits on the critical path for no reason.** Login plus GetPolicy took **4.2 s, 6.9 s and 11.7 s** across three cold runs (measured against the sandbox). It runs only after every page is read. It could run during extraction and be fully hidden.
4. **Queue hops add avoidable seconds on Vercel.** Ingest, then each page, then adjudicate are three sequential QStash round trips plus cold starts (estimated 3-8 s). Page publishes are also sent one by one. There is no sweep at all outside Vercel, so in the Docker Compose install, a restart loses jobs permanently.

Estimated end-to-end time for a 5-page claim on Vercel today is **35-110 s**. Extraction thinking takes 20-90 s, the core 4-12 s, and queue hops plus cold starts 3-8 s. With the fixes below, an estimated **20-50 s** is realistic.

`bun test src`: 185 pass, 1 skip, 0 fail (measured).

## Where the time goes (one 5-page claim, Vercel + QStash, estimated)

| Step | Today | Notes |
|---|---|---|
| POST /api/eval/claims → 202 | 0.3-1 s | 3-4 DB writes plus 1 QStash publish (QStash is not hosted in India, so about 150-250 ms per round trip from bom1) |
| QStash → `claim.ingest` delivery plus cold start | 0.5-3 s | Cold start covers Next, Prisma, sharp and pdf-lib |
| Downloads, run one after another | 0.5-1.5 s | 5 files at about 0.1-0.3 s each from CloudFront |
| Fan-out: 5 publishes, one after another | 0.8-1.3 s | `fanOutPages` awaits each `enqueue` in a loop |
| Page deliveries in parallel, each with its own cold start | 0.5-3 s | Overlaps across pages |
| **Vision call per page (slowest page decides)** | **20-90 s** | 1.4k-4.4k output tokens at medium effort; output throughput is assumed, not measured |
| Hand-off to `claim.adjudicate` | 0.5-2 s | One more QStash hop |
| **Core Login + GetPolicy** | **4-12 s (measured)** | Sandbox: 6.1+5.5 s, 2.2+2.1 s, 2.5+4.4 s |
| Fraud checks, rules, one transaction | <0.2 s | Duplicate lookup is a sequential scan (finding 7) |
| Grader poll interval | 0-n s | Not under our control |

## Findings, ranked by impact

### 1. The max_tokens retry path always fails inside the SDK (reliability and cost: high)
- **Where:** `src/lib/extraction/index.ts:19` (`RETRY_MAX_TOKENS = 32_000`) and `:149`; `src/lib/llm.ts:57` (non-streaming `messages.parse`).
- **Measured:** `@anthropic-ai/sdk` 1.24.0 throws `AnthropicError: Streaming is required for operations that may take longer than 10 minutes` for `max_tokens: 32000` on a non-streaming request. It does this before any network call (the check is in `calculateNonstreamingTimeout`, `client.js:996`). With 16,000 it proceeds. Script: `/private/tmp/claude-501/s/512079491628/scratchpad/perf/sdk-timeout.ts`.
- **Effect:** When a dense page truncates at 16k, the "retry with more room" never happens. `describeError` turns the error into a retryable `api_error`, so the whole page job re-runs the same 16k call up to 4 times. That costs up to 4 x 16k output tokens = **up to $1.28 wasted per page**, and the page is then marked failed. A page that big would also take an estimated 200-400 s per attempt, which collides with finding 2.
- **Fix:** Use `client.messages.stream(...).finalMessage()` in `AnthropicLlmClient` (streaming supports structured output). Or keep the retry at `max_tokens: 16000` with `effort: "low"`. Also log the stop reason, so truncation is visible in `LlmCall`.

### 2. Jobs killed by the platform loop forever; the attempt cap is checked only in `catch` (reliability: high)
- **Where:** `src/lib/queue/index.ts:56-63` (the claim `updateMany` has no `attempts < maxAttempts` condition) and `:79` (`dead` is computed only in `catch`). The sweep is at `:107-121`.
- **Effect:** If a function is killed (Vercel `maxDuration` 300 s, an out-of-memory error, a deploy), the `catch` never runs. The job stays `running` until its lock expires at 5 minutes. Then the sweep re-dispatches it and `runJob` claims it again with `attempts` = 5, 6, 7 and so on, with no limit. A page that reliably takes more than 300 s burns a full Opus call (up to about $0.32 at 16k output) every 5-6 minutes, indefinitely. The claim stays `processing` forever, which the grader scores as never ready. `page.extract` only marks the page failed when `extractPage` throws with `attempt >= 4` (`src/lib/pipeline/index.ts:80`), so a kill never reaches that branch.
- **Fix:** In `runJob`, before running the handler, if `job.attempts > job.maxAttempts`, mark the job `dead` and call `onDeadJob` (or a kind-specific give-up hook, so `page.extract` marks the page failed and calls `maybeAdjudicate` instead of failing the claim). Make the sweep skip jobs with `attempts >= maxAttempts`. Keep `LOCK_MS` strictly greater than `maxDuration` (for example 330 s), so a live run is never re-claimed.

### 3. Output tokens dominate cost and latency, and medium effort applies to every page (cost and latency: high)
- **Where:** `src/lib/extraction/index.ts:17` (`EXTRACTION_EFFORT = "medium"` for every page), `:149`.
- **Estimated per page** (Opus 5.5 at $4/M input, $20/M output, cache read $0.20/M; system prompt measured at 7,697 characters, about 2.0-2.6k tokens; output schema 1,629 characters, about 0.45k tokens; image average measured at about 2,700 visual tokens with the high-resolution formula):
  - Input: about 5.6k tokens, so $0.022 uncached or about $0.012 when the system prompt hits the cache.
  - Output: about 0.4k JSON plus 1-4k adaptive thinking at medium, so 1.4-4.4k tokens, which is **$0.028-0.088**.
  - Per claim (4.8 pages): **$0.19-0.48, about ₹17-42.** Output is 60-85% of it.
- **Latency:** thinking tokens are most of the 20-90 s per page.
- **Fix (no model change):** read every page at `low` effort first. Then run the deterministic checks the code already has: the line sum against `printed_total`, `confidence < 0.8`, and required fields that are null on a bill or discharge page. Re-read at `medium` only when one of those fails. Most pages (ID, prescription, lab, clean bills) never need medium. Estimated saving: 40-60% of output tokens and roughly halved p50 page latency. Bonus for fraud scoring: the planted `total_mismatch` claims get a second, careful read before they are flagged. Validate with `scripts/extract-gold.ts --effort low|medium` once a key exists.
- **Options that change the model** (the project rule is `claude-opus-5-5`, so these are the user's call): Claude Sonnet 5.5 ($2/$10) halves the price. Claude Haiku 5.5 ($0.10/$0.50) could classify pages but would not do bill extraction. Fast mode on Opus 5.5 ($8/$40, up to 2.5x output speed) is a latency lever that doubles cost. The Batch API (50% off) does not fit a grader that waits on each claim.

### 4. The core sits on the critical path after extraction; it could run in parallel (latency: high)
- **Where:** `src/lib/pipeline/process.ts:16` (`getPolicy` is called only inside `claim.adjudicate`). The cache in `src/lib/core/index.ts:59-76` and the session in `src/lib/core/session.ts` are per process.
- **Measured:** Login + GetPolicy took 4.2-11.7 s cold. A warm GetPolicy takes 2-5.5 s. On Vercel, each new instance has its own `SessionManager` and policy cache, so most adjudications pay for a Login. Under SYSTEM_BUSY, `withRetry` can spend up to its 120 s budget (`src/lib/core/retry.ts:11`).
- **Fix:** Start the policy fetch during `claim.ingest`. Either enqueue a `claim.policy` job, or run `getPolicy` concurrently with the downloads, and store the result in `Claim.member`. `processClaim` then reads `claim.member` and calls the core only if it is missing. This hides 4-12 s per claim behind extraction.

### 5. A permanent core fault (POLICY_NOT_FOUND) fails the claim after 4 useless retries (robustness: high for grading)
- **Where:** `src/lib/pipeline/process.ts:16`; `src/lib/queue/index.ts:77-95` retries every error, including non-retryable `CoreFault`s.
- **Measured:** POLICY_NOT_FOUND takes 3.9-5.8 s per call. The claim is retried 4 times (about 20-25 s of core calls plus 2+4+8 s of backoff), then marked `failed`. `docs/architecture.md` §6.3 says it should go to `query` with the fault text. A planted claim with a bad policy number currently scores as `failed`, not `query`.
- **Fix:** Catch non-retryable `CoreFault` in `processClaim`. Adjudicate with `member: null`: `unadjudicable` already exists in `src/lib/adjudication/index.ts:10` and returns `query`. Mark the claim `ready` with the reason. More generally, add a `PermanentJobError` (or honour `retryable === false`) in `runJob` so these errors go straight to the give-up path.

### 6. Extra queue hops and one-by-one publishes on Vercel; no sweep outside Vercel (latency and reliability: medium)
- **Where:** `src/lib/pipeline/index.ts:51` (publishes awaited one at a time in a loop); `src/lib/queue/index.ts:37-50`; the sweep exists only as a QStash schedule (`src/app/api/jobs/sweep/route.ts`).
- **Effect:** 3 sequential QStash round trips plus cold starts, estimated at 3-8 s per claim. Each `enqueue` does a DB insert and an HTTP publish to a non-Indian region, about 0.2-0.3 s per page. In the Docker Compose install (no `QSTASH_TOKEN`), retries are `setTimeout`s held in memory, and nothing ever runs `sweep()`. A restart or crash leaves jobs `queued` or `running` forever.
- **Fix:**
  1. Fan out with one `db.job.createMany` plus `qstash.batchJSON` (or `Promise.all` over publishes).
  2. Add an inline fast path. After creating page jobs, `claim.ingest` calls `runJob(pageJobId)` for each page with `Promise.all` in the same invocation. With 6 pages or fewer and a 300 s limit this fits, and the conditional claim makes the later QStash delivery a no-op. Do the same with `claim.adjudicate` when the last page finishes. Queue durability stays intact and about 2 hops disappear.
  3. When `QSTASH_TOKEN` is unset, start a `setInterval(sweep, 30_000)` once per process, for example from Next's `instrumentation.ts`.

### 7. The cross-claim duplicate lookup is a sequential scan; the total lookup has no index (database: medium, grows with volume)
- **Where:** `src/lib/fraud/index.ts:28-41`. The only index on `ExtractedField` is `(claimId, name)` (`prisma/schema.prisma`), which cannot serve `name = 'billNumber' AND value ILIKE ...`. `Claim.totalBilledPaise` has no index.
- **Measured** on temporary tables in the local Postgres 17 (480k `ExtractedField` rows, which is 60k claims, about 1.5 months of volume): the `ILIKE` query took **88 ms with a sequential scan**. With an index on `(name, lower(value))` and `lower(value) IN (...)` it took **0.12 ms**. The `totalBilledPaise` lookup over 60k claims took 2.5 ms sequentially and 0.02 ms with an index. Both scans grow linearly, so expect hundreds of ms per adjudication after a year.
- **Side bug:** `mode: "insensitive"` compiles to `ILIKE`, so `_` and `%` in a bill number act as wildcards.
- **Fix:** Add a migration with `CREATE INDEX ON "ExtractedField" (name, lower(value))` (raw SQL) and `@@index([totalBilledPaise])` on `Claim`. Query with `lower(value) = ANY($1)` through `$queryRaw`, or store a normalised `valueNorm` column with a plain index. Migrations need the user's approval before they run anywhere but the local database.

### 8. Connection pooling is not set up for serverless (reliability at scale: medium)
- **Where:** `src/lib/db.ts:7` (`new PrismaPg({ connectionString })` with the `pg` default of up to 10 connections per instance and no idle timeout).
- **Effect:** On Vercel, each concurrently running instance opens its own pool. A burst of 40 page invocations can hold up to 400 connections. Small Neon computes allow about 100 direct connections, so a burst returns "too many connections", and each one becomes a job retry.
- **Fix:** Use Neon's pooled (`-pooler`) connection string in production. Set `max: 3-5` and `idleTimeoutMillis: 10_000` on the adapter. On Fluid compute, register the pool with `attachDatabasePool` from `@vercel/functions`, so idle clients close before the instance suspends.

### 9. Ingest is all-or-nothing and parts of it run outside the error boundary (robustness: medium)
- **Where:**
  - `src/lib/pipeline/index.ts:21-26`: downloads run one at a time, and one bad URL fails the whole claim after 4 job attempts. Each attempt makes 3 downloads with a 60 s timeout and 1+2+4 s waits, so the worst case is about 13 minutes before `failed`.
  - `src/lib/files.ts:30-43`: no size cap, so a huge file is buffered whole in memory.
  - `src/lib/pipeline/index.ts:63`: `pdfSinglePage` runs before the `try`, so a corrupt PDF page kills the whole claim (through `onDeadJob`) instead of marking one page failed.
  - `src/lib/pipeline/index.ts:80`: a refusal (`ExtractionError.retryable === false`) is still retried 4 times, at 4x the cost.
- **Fix:** Download with `Promise.all` and a byte cap (for example 25 MB). Record a failed file as an audit event and continue, ending in `query`. Move `pdfSinglePage` inside the `try`. Mark the page failed immediately when `err.retryable === false`.

### 10. Each page job reloads and re-parses the whole source document (memory: low today, high for large PDFs)
- **Where:** `src/lib/pipeline/index.ts:58` (`include: { document: true }` pulls `bytes`) and `src/lib/files.ts:21-28` (`PDFDocument.load` of the full file for every page).
- **Measured:** on the real pack this is negligible. Every PDF has one page, `pdfSinglePage` returns early, and loading all 289 files plus running sharp peaked at 164 MB RSS. But an N-page PDF of S MB means N parallel invocations each fetch S MB from Postgres and parse it: a 40-page, 20 MB scan is 800 MB transferred and 40 full parses.
- **Fix:** Split once during ingest and store each page's bytes on its own row (a `PageBlob` table, or `Page.bytes`). Then `page.extract` selects one page's bytes only.

### 11. Scanned PDFs are sent as `document` blocks; their embedded JPEG could be sent as an image (cost and control: medium)
- **Where:** `src/lib/extraction/index.ts:69-73`.
- **Measured:** each pack PDF wraps one DCT (JPEG) image of about 1,270x1,780 px and about 200-240 KB, and has no text layer. As a `document`, the API rasterises the page at a size we do not control, and PDF pages carry document-processing overhead. The SDK docs also note that PDF coordinates cannot be mapped back, which matters for the workbench's source-page highlighting (`bbox`).
- **Fix:** When a page is a single full-page DCT image, extract the raw stream with pdf-lib and send it through `prepareImage` as an `image` block. The pdf-lib code path is already exercised in `/private/tmp/claude-501/s/512079491628/scratchpad/perf/measure.ts`. This gives predictable tokens (about 2,900 for 1,270x1,780) and coordinates that map back. Before switching, compare token counts with `count_tokens` once a key exists.

### 12. Image preparation re-encodes photos that are already within limits (latency and quality: low)
- **Where:** `src/lib/extraction/image.ts:11-22`.
- **Measured:** every pack photo is 2,000 px or less on the long edge, and about 160 KB in size. Re-encoding to q85 mozjpeg takes **119 ms per image** and saves only about 4% of bytes (154 KB average out), at the price of a second lossy generation on handwriting.
- **Fix:** If there is no EXIF rotation, the long edge is 2,000 px or less, and the input is already a JPEG under the size cap, pass the original bytes through.
- **Cost option:** downscaling portrait scans to a 1,568 px long edge cuts visual tokens from about 3,800 to about 2,300 (-40% of image tokens, about -$0.006 per page). Accuracy on dense bills has to be tested first, so this is an option, not a default.

### 13. Prompt caching probably works, but parallel pages defeat it on the first burst; no ₹ cost recorded (cost: low)
- **Where:** `src/lib/llm.ts:60`. The system prompt is stable and above the 512-token minimum for Opus 5.5, so the breakpoint is valid.
- **Effect:**
  1. All pages of the first claim fire at the same moment, so each writes the cache at 1.25x (about $0.01 per write) and none of them reads it. Later claims within 5 minutes do read it.
  2. `LlmCall` has no cache-write column. Writes are folded into `inputTokens` (`src/lib/extraction/index.ts:105`), so the hit rate cannot be audited from the table.
  3. The brief asks for **₹ cost per claim** (G1), but only USD is stored.
- **Fix:** Optionally warm the cache once per process with a `max_tokens: 0` request before the fan-out. Use a 1 h TTL if claims arrive more than 5 minutes apart. Add a `cacheWriteTokens` column. Compute ₹ with a configured `USD_INR` rate in the eval report. Once a key exists, check that `cache_read_input_tokens > 0` on the second claim.

### 14. Document bytes live in Postgres rows (storage cost: low for the contest, real for production)
- **Where:** `Document.bytes` in `prisma/schema.prisma`.
- **Measured:** about 0.95 MB per claim (45.7 MB for 60 claims). At 40,000 claims a month that is about **38 GB a month**, growing without bound. Already-compressed JPEG gains nothing from TOAST. Reads are fine today because the only path that loads bytes is `page.extract`, once per page.
- **Fix (production):** move the bytes to object storage in Mumbai (S3 ap-south-1) and keep the key and sha256 in Postgres. For the contest it is acceptable as is.

### 15. The status GET is cheap enough for polling (low)
- **Where:** `src/app/api/eval/claims/[id]/route.ts:7`. One unique-index lookup on `externalId`. The row has no document bytes, only small JSON (`member`, `fields`): about 1-3 ms of database time.
- **Minor issues:** it selects every column, which `select` can trim. It calls `decodeURIComponent` on a parameter Next has already decoded, so a `claim_id` containing `%` breaks. Two concurrent first POSTs for the same `claim_id` race on the unique `externalId` and one returns a 500 (`src/app/api/eval/claims/route.ts:22-29`); catch P2002 and re-read.

### 16. Smaller correctness notes found along the way
- `maybeAdjudicate` (`src/lib/pipeline/index.ts:90-106`): a slow page's progress write can land after the claim reached `ready` and set `progress` back below 100. Guard it with `where: { stage: "reading_pages" }` in an `updateMany`.
- Only the primary bill number is stored in `ExtractedField` (`process.ts:37`). A second bill inside a claim can never be matched across claims by number, only by total.
- With the SDK default of 2 retries times 4 job attempts, a 429 or 529 storm can make up to 12 API calls per page. This is acceptable, but `maxRetries` should be set explicitly so the wall-clock time stays under 300 s.

## Fix work packages

These are four independent packages. Their file sets do not overlap, so each can go to a separate implementer on a separate branch. Each one has to pass `bun test src` and `make lint`.

### WP1: Queue correctness and dispatch speed
- **Files:** `src/lib/queue/index.ts`, `src/app/api/jobs/run/route.ts`, `src/app/api/jobs/sweep/route.ts`, and a new `src/instrumentation.ts` for the local sweep.
- **Work:**
  1. Enforce `attempts <= maxAttempts` at claim time, with a give-up hook per job kind (finding 2). The hook API is `registerHandler(kind, handler, { onGiveUp })`, so WP3 can plug in "mark the page failed".
  2. Fail immediately on non-retryable errors: a `PermanentJobError`, or any error with `retryable === false`.
  3. Make `LOCK_MS` greater than `maxDuration`.
  4. Add `enqueueMany`, using `createMany` plus `qstash.batchJSON`.
  5. Export a `runInline(jobIds)` helper with bounded concurrency.
  6. Make the sweep skip jobs that exhausted their attempts.
  7. Add the in-process sweep interval when `QSTASH_TOKEN` is unset.
- **Tests:** add queue unit tests for the kill-and-reclaim loop and for permanent errors.

### WP2: Extraction cost and latency
- **Files:** `src/lib/llm.ts`, `src/lib/extraction/index.ts`, `src/lib/extraction/image.ts`, a new `src/lib/extraction/pdf-image.ts`, and `scripts/extract-gold.ts`.
- **Work:**
  1. Switch to streaming plus `finalMessage()`, which fixes the 32k retry (finding 1).
  2. Run `low` effort first and escalate to `medium` on a sum mismatch, low confidence or missing required fields (finding 3).
  3. Send a scanned PDF page's embedded JPEG as an image (finding 11).
  4. Pass through images that are already within limits (finding 12).
  5. Set `maxRetries` and the timeout explicitly.
  6. Report ₹ per claim and the cache hit rate in `extract-gold.ts`.
- **Validation:** do not change the default model. Validate against the gold set with `--fake` now, and with a key later, comparing field F1 and $ per claim for medium-only against low-then-escalate.

### WP3: Pipeline critical path and failure tolerance
- **Files:** `src/lib/pipeline/index.ts`, `src/lib/pipeline/process.ts`, `src/lib/files.ts`, `src/lib/core/handlers.ts`.
- **Work:**
  1. Prefetch the policy during ingest and store it on `Claim.member`; `processClaim` reuses it (finding 4).
  2. Turn a non-retryable `CoreFault` into a `ready` claim with decision `query` (finding 5).
  3. Download in parallel with a byte cap, and let a single bad file degrade the claim instead of failing it (finding 9).
  4. Move `pdfSinglePage` inside the `try`, and fail refused pages immediately.
  5. Fan out with WP1's `enqueueMany` and run pages inline (finding 6). This depends on WP1's exported API only, so stub it until WP1 merges.
  6. Guard the progress write so it cannot run after `ready`.

### WP4: Database indexes, pooling and the status endpoint
- **Files:** `prisma/schema.prisma`, a new migration under `prisma/migrations/`, `src/lib/fraud/index.ts`, `src/lib/db.ts`, `src/app/api/eval/claims/[id]/route.ts`, `src/app/api/eval/claims/route.ts`.
- **Work:**
  1. Add the `(name, lower(value))` raw-SQL index, `Claim.totalBilledPaise` index and `LlmCall.cacheWriteTokens` column.
  2. Rewrite the duplicate lookup to use `lower(value) = ANY(...)`, with no `ILIKE` wildcards (finding 7).
  3. Configure the pool: `max`, idle timeout, `attachDatabasePool` and the Neon pooled URL in `.env.example` documentation (finding 8).
  4. Trim the status GET with `select` and drop the double decode.
  5. Handle P2002 on concurrent first POSTs (finding 15).
- **Approval:** the migration needs the user's approval before it is applied anywhere except the local database.

## How things were measured
- Claims pack downloaded to `/private/tmp/claude-501/s/512079491628/scratchpad/perf/pack` (not into the repo). Sizes, page counts, embedded image sizes, sharp timing and RSS came from `/private/tmp/claude-501/s/512079491628/scratchpad/perf/measure.ts`.
- SDK limit: `/private/tmp/claude-501/s/512079491628/scratchpad/perf/sdk-timeout.ts`, which sends no request to Anthropic.
- Core latency: `bun scripts/core-smoke.ts`, run three times read-only, without `--submit`.
- Query plans: `EXPLAIN ANALYZE` on session-local TEMP tables in the local Docker Postgres. No schema changes and no migrations.
- Not measured: real token counts, cache hits and Opus output speed, because there is no API key. Every $/₹ and per-page time figure above is an estimate, and the first thing to confirm once a key exists is `LlmCall` rows from one `extract-gold.ts` run.

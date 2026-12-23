# Architecture

This is the component reference: what each part does, where it lives, and the guarantees it gives. For the picture-first version (claim lifecycle, the grader hook path, the payable waterfall, what the model does versus what code does) read [how-it-works.md](how-it-works.md). The reasoning behind the main choices is in [decisions.md](decisions.md).

## Status at a glance

| Component | Where | State |
|---|---|---|
| Ingestion queue | `src/lib/queue/index.ts`, `src/lib/pipeline/index.ts`, `src/app/api/jobs/*` | Built |
| Page reading (vision model) | `src/lib/extraction` (`extractPageWithModel`, `mergeFacts`), prompt in `prompt.ts` | Built |
| Rules engine | `src/lib/adjudication` (`adjudicate`, rulesets in `policies.ts`) | Built |
| LLM clause interpretation | `src/lib/adjudication/clause-reasoning.ts` | Seam and citation check built; `interpretClause` returns `null`, so no model call is made today |
| Fraud signals | `src/lib/fraud` (`detectFraud`) | Built |
| Officer workbench | `src/app/(app)/claims`, `src/app/(app)/metrics`, `src/app/(app)/audit`, `src/components/claim` | Built |
| Grounded officer chat | `src/lib/chat`, `src/app/api/claims/[id]/chat` | Built |
| SOAP core adapter | `src/lib/core` (session, retry, `push.ts`, `handlers.ts`) | Built, including `core.push` and `core.reconcile` |
| Audit log | `src/lib/audit.ts`, `AuditEvent` table, `scripts/verify-audit-chain.ts` | Built |
| Evals | `src/lib/evals/hook.ts` (grader hook); `scripts/eval.ts` and `src/lib/evals/*` (see [evals/README.md](../evals/README.md)) | Built |

## Flow

```mermaid
flowchart LR
  subgraph In["Intake"]
    A["POST /api/eval/claims<br/>or officer upload"]
  end
  subgraph Q["Ingestion queue (Postgres Job table)"]
    J1["claim.ingest<br/>download, sha256, split pages"]
    J2["page.extract x N<br/>one job per page"]
    J3["claim.adjudicate"]
  end
  subgraph R["Reading"]
    V["Vision model<br/>classify + extract one page"]
  end
  subgraph D["Decision support"]
    M["mergeFacts<br/>claim facts, each with source page"]
    F["detectFraud<br/>deterministic checks"]
    E["adjudicate<br/>deterministic rules engine"]
    L["LLM clause interpretation<br/>(seam, quoted citation)"]
  end
  subgraph W["Officer workbench"]
    WQ["Queue"] --> WC["Claim view: fields to pages,<br/>lines to clauses, fraud evidence"]
    WC --> WD["Approve / override with reason"]
  end
  subgraph C["SOAP core adapter"]
    P["core.push<br/>SubmitClaimDecision(RequestId)"]
    RC["core.reconcile<br/>GetClaimStatus"]
  end
  CORE[("Starr core system<br/>SOAP/XML")]
  DB[("Postgres<br/>documents, pages, facts,<br/>adjudications, audit, jobs")]

  A --> J1 --> J2 --> V --> J2
  J2 -->|last page done| J3
  J3 -->|GetPolicy| CORE
  J3 --> M --> F --> E
  E -.->|ambiguous applicability only| L
  L -.-> E
  E --> WQ
  WD --> P --> CORE
  P --> RC --> CORE
  J1 & J2 & J3 & WD & P & RC --> DB
```

## Sequence for one claim

```mermaid
sequenceDiagram
  autonumber
  participant G as Caller (grader or upload)
  participant API as Next.js route (bom1)
  participant DB as Postgres (Mumbai)
  participant QS as QStash
  participant RUN as /api/jobs/run
  participant LLM as Vision model
  participant CORE as SOAP core
  participant O as Officer

  G->>API: POST /api/eval/claims {claim_id, policy_number, files, network}
  API->>DB: create Claim (queued), AuditEvent claim.received, Job claim.ingest
  API->>QS: publish {jobId}
  API-->>G: 202 {status_url}
  QS->>RUN: {jobId}
  RUN->>DB: conditional claim of the job (queued -> running)
  RUN->>DB: store Document bytes + sha256, create Page rows, enqueue page.extract per page
  loop each page (parallel jobs)
    QS->>RUN: {jobId}
    RUN->>LLM: one page image
    LLM-->>RUN: PageExtraction (doc type, fields, line items)
    RUN->>DB: Page.extraction, status done, progress
  end
  RUN->>DB: last page: stage reading_pages -> adjudicating (only one job wins)
  RUN->>DB: enqueue claim.adjudicate
  QS->>RUN: {jobId}
  RUN->>CORE: Login (if no live session), GetPolicy
  RUN->>RUN: mergeFacts, detectFraud, adjudicate (deterministic)
  RUN->>DB: one transaction: fields, line items, fraud signals, new Adjudication version, Claim ready
  G->>API: GET status_url
  API-->>G: {status: ready, result: {decision, payable_amount, fields, fraud_flags}}
  O->>API: approve, or override with reason (workbench)
  API->>DB: OfficerAction, AuditEvent, CoreSubmission(requestId unique)
  API->>DB: enqueue core.push (runs after a 10 s undo window)
  QS->>RUN: {jobId}
  RUN->>CORE: SubmitClaimDecision(RequestId)
  alt SESSION_EXPIRED
    RUN->>CORE: Login, retry same RequestId
  else SYSTEM_BUSY or timeout
    RUN->>DB: job back to queued with backoff, same RequestId
  end
  CORE-->>RUN: reference number
  RUN->>DB: CoreSubmission submitted, enqueue core.reconcile
  RUN->>CORE: GetClaimStatus
  RUN->>DB: coreStatus, corePayablePaise, reconciledAt, audit event on mismatch
```

## Components

### 1. Ingestion queue

`claim.ingest` downloads each file, sniffs the MIME type, stores the raw bytes and sha256 in `Document`, and creates one `Page` row per PDF page. It skips URLs it has already stored, so a retried ingest does not duplicate documents. It then enqueues one `page.extract` job per pending page. When the last page finishes, `claim.adjudicate` runs. Progress is written to `Claim.stage` and `Claim.progress` (5 downloading, 15 to 75 while pages are read, 80 adjudicating, 100 ready).

**Job state lives in Postgres; QStash carries only the job id.** The `Job` table holds kind, payload, status, attempts, `maxAttempts`, `runAfter`, `lockedUntil` and `lastError`. QStash delivers `{jobId}` to `POST /api/jobs/run` with a verified signature. This split has three reasons:

1. QStash is not hosted in India. A message that contains only an opaque id moves no claim data out of the country.
2. Retries, backoff and failure reasons are queryable with SQL, next to the claim they belong to. The workbench can show "page 3 failed: reason" without asking the queue provider.
3. Delivery can be lost or doubled without corrupting state. A `POST /api/jobs/sweep` schedule (every minute) re-dispatches queued jobs older than 30 seconds and running jobs whose lock expired. Locally, with no `QSTASH_TOKEN`, the same jobs run in-process via `setTimeout`, and `src/instrumentation.ts` starts the same sweep in-process every 30 seconds, so a restart does not strand jobs.

**Per-page jobs fit serverless time limits.** Job routes run with `maxDuration` 300 s. A 40-page claim read in one function would exceed that. One page per job keeps each call to a single vision request, lets pages run in parallel, and means a failed page retries alone. A page that fails four times is marked `failed`, audited as `page.extract_failed`, and the claim still proceeds so an officer sees what is missing instead of a stuck claim.

Retries use exponential backoff (2 s, 4 s, 8 s, capped at 60 s). The queue guarantees these properties:

1. **The attempts cap holds even when the platform kills a run.** A run that hits the 300 s limit, runs out of memory or is cut off by a deploy never reaches its `catch`. The claim condition itself requires `attempts < maxAttempts`, so once the attempts are spent, the next delivery or sweep takes the give-up path instead of running the handler again.
2. **A live run is never claimed twice.** The lock (`LOCK_MS`, 330 s) outlives the route's `maxDuration` (300 s).
3. **Permanent errors skip the remaining attempts.** A `PermanentJobError`, or any error with `retryable === false` (such as a `CoreFault` for `POLICY_NOT_FOUND`), goes straight to the give-up path.
4. **Give-up is per job kind.** `registerHandler(kind, handler, { onGiveUp })` lets a kind decide what giving up means. Without a hook, the job becomes `dead`, the claim is marked `failed` with the error line, and a `job.dead` audit event is written. If the hook itself fails, the job waits 60 s and the sweep retries the hook; the handler is not run again.
5. **Errors are stored redacted.** `Job.lastError` and audit payloads hold `safeErrorText(err)` from `src/lib/redact.ts`: name, code and at most 200 characters, with markup removed and digit runs of 12 or more masked. Stacks are never stored.

Fan-out uses `enqueueMany` (one insert and one batched QStash publish). `runInline(jobIds)` runs already-enqueued jobs inside the current invocation with bounded concurrency; their QStash delivery then finds the job claimed or finished and skips, so durability does not depend on the inline call. QStash flow control (key `llm`, `QSTASH_LLM_PARALLELISM`, default 8) caps how many `page.extract` deliveries run at once across all claims.

### 2. Page reading with a vision model

`extractPageWithModel` sends one page (a one-page PDF or an image) to the vision model and parses the reply against `PageExtractionSchema` (zod). Each page gets a doc type (`bill`, `discharge`, `prescription`, `id`, `lab`, `other`), confidence, handwritten flag, language, patient identity, dates, diagnosis, procedure, bill number, room type and rate, printed total, and line items with a category from a fixed list. For the key fields and every bill line it also returns a box on the page (`{x, y, w, h}` as 0-1 fractions) and the text as printed. Hindi and Devanagari digits are read and transliterated, with the original kept in notes. Scanned PDF pages that are a single JPEG are sent as images (`pdf-image.ts`). Amounts come back in rupees as printed and are converted to paise once.

`mergeFacts` builds the claim-level `ClaimFacts`. Every scalar is a `Sourced<T>`: the value plus the `pageId` it came from. Every line carries its `pageId`. All identities seen per page are kept for cross-document checks. Duplicate copies of the same bill (same bill number and amounts, different file bytes, as in CLM007 and CLM019) are counted once.

Each model call is logged to `LlmCall` with step, model, tokens, cost and latency.

### 3. Deterministic rules engine, with an LLM clause interpretation seam

`adjudicate(facts, fraud)` returns an `AdjudicationResult`: decision, payable and billed paise, one `LineDecision` per bill line (payable, reason, clauses), ordered claim-level `steps` (label, delta, running total, clauses), citations and the engine and ruleset versions.

The order of operations is fixed in code and reproduces all 20 gold payables (see `data/gold/FINDINGS_*.md`):

1. Start from the bill's line items, each bill counted once.
2. Remove 5.1 non-payables at 100%.
3. Cap room rent at the plan's per-day limit (4.1). Only a rate above the limit triggers anything.
4. Reduce nursing, doctor, surgeon, anaesthetist and OT lines by limit / charged rate (4.2). Pharmacy, implants, consumables and diagnostics stay whole. Each reduced line is rounded half-up to the rupee, then summed.
5. Apply sub-limits such as cataract 4.3, after other deductions.
6. Apply co-pay 6.1 last (Senior 20% always, Smart 10% at age 61 or more, Family none).
7. Waiting periods 3.1 and 3.2 from the first policy start date; 3.2 is satisfied on the same calendar day 24 months later.
8. Decide: `query` on any 7.4 document problem (payable still computed), `reject` when nothing is payable, `partial` when limits, sub-limits or co-pay cut the amount or non-payables are a large share, `approve` otherwise. The approve/partial boundary for non-payable-only claims is a working threshold of 5% of billed, inferred from gold and listed as a discovery question in `rollout.md`.

**The clause interpretation seam.** Some questions are about whether a clause applies, not about arithmetic: is "renal calculus" one of the 3.2 conditions, is this admission an accident (3.1 exemption), is "patient care kit" a 5.1 item, does 5.2 exclude this treatment. Today `interpretClause` returns `null` and deterministic keyword rules answer all of these for the 20 gold claims; the seam, its citation check and its fail-safes are built and tested so a model can be plugged in without touching the arithmetic. When enabled, the engine is designed to ask the LLM only these yes/no applicability questions, and only when the deterministic mapping has no answer. The model must return its answer with a verbatim quote from the policy wording. The engine checks that the quote is a substring of the plan's wording; if it is not, the answer is discarded and the claim goes to `query`. The engine, not the model, then applies the consequence. The quote is stored in the adjudication's citations and shown to the officer next to the line it affected.

### 4. Fraud signals

`detectFraud(facts)` runs deterministic checks and returns `FraudSignalResult` items with type, severity, message and evidence. The four graded flags:

| Flag | Check | Gold example |
|---|---|---|
| `duplicate_bill` | Same bill number and amounts already seen on another claim (database lookup). A duplicate page inside one claim is deduplicated, not flagged. | Within-claim dedupe: CLM007, CLM019 |
| `impossible_dates` | Discharge before admission, or bill date before admission, on any document | CLM016 |
| `total_mismatch` | Printed total differs from the sum of line items | CLM008 |
| `name_age_mismatch` | Name or age differs between documents, or between documents and the core member record | None in the first 20 |

File hashes are stored but are not the duplicate test: the gold duplicates are byte-different and pixel-identical. Benign noise seen in gold (prescriber differs from treating doctor, drugs unrelated to diagnosis, missing lab report, one-year age rounding) is deliberately not flagged.

### 5. Officer workbench

Screens (all under `src/app/(app)`, components in `src/components`):

1. **Queue** (`/claims`): status, stage and progress, proposed decision, payable, signals, a 15-day clock chip, assignment, filters and search. Officers can also register a claim and upload files (`/claims/new`).
2. **Claim view** (`/claims/[id]`): page rail, page viewer and tabs (Summary, Lines, Signals, Identity, History, Ask) with a sticky decision bar. Every field, bill line, waterfall row and clause is clickable: it opens the source page and draws the stored box (labelled "approximate"), or quotes the source text when no box was located. Deep links: `?page=`, `?field=`, `?line=`, `?tab=`.
3. **Decisions** (`POST /api/claims/[id]/decision`, `src/lib/claims/decisions.ts`): approve, override (decision and amount, reason category and a note), undo within 10 s, sign-off and return, reopen, query (with a letter preview), documents received, refer (medical, SIU, lead) and signal review. Each writes an `OfficerAction` and an audit event. A rejection, or an amount over the officer's approval limit, waits for a team lead's sign-off.
4. **Metrics** (`/metrics`): turnaround, share within 15 days, handling time, override rate, ₹ model cost per claim, ageing with estimated delay interest, stage times, copilot versus officer agreement. Every number drills down to the claim ids it counts (`/metrics/claims`).
5. **Audit** (`/audit`): every event in chain order with filters and CSV export, and the result of a full hash-chain check at the top.

The eval hook prefers `officerDecision` and `officerPayablePaise` over the copilot's values when they exist.

### 6. SOAP core adapter

`src/lib/core` wraps the four SOAP 1.1 operations: Login, GetPolicy, SubmitClaimDecision and GetClaimStatus. The core answers in 2 to 6 s, sessions last 5 minutes or 25 calls and can expire early at random, and it raises SESSION_EXPIRED, POLICY_NOT_FOUND, INVALID_REQUEST and SYSTEM_BUSY. The adapter (`session.ts`, `retry.ts`, `push.ts`):

1. Cache one session and count its calls; log in again before the limit and on SESSION_EXPIRED, then retry the same call once.
2. Treat SYSTEM_BUSY and timeouts as retryable: the job goes back to the queue with backoff.
3. Treat POLICY_NOT_FOUND and INVALID_REQUEST as permanent: no retry, the claim goes to `query` with the fault text.
4. Pushes each officer decision with a `RequestId` (below), then reconciles with GetClaimStatus 60 s later and compares the core's payable with ours (`core.reconciled` or `core.mismatch`).
5. Refuses to push anything without an officer decision in force on the latest adjudication, and refuses a rejection without a different team lead's sign-off (`pushDecision`). A query is never sent.
6. Sends a changed decision as an amendment: the RequestId is bound to the officer action, so reopen and re-decide produces a new RequestId and the remark "Amends core ref N".

`bun scripts/core-smoke.ts` exercises the live sandbox.

## Idempotency

Every step can run twice without a second effect.

1. **Conditional job claiming.** `runJob` moves a job to `running` with one `updateMany` whose `where` requires `queued`, or `running` with an expired lock, and `runAfter <= now`. If zero rows change, the delivery is a duplicate and is skipped. Two QStash deliveries of the same id cannot both run.
2. **Single transition to adjudication.** Every finishing page calls `maybeAdjudicate`. Only the update that moves `stage` from `reading_pages` to `adjudicating` gets `count === 1`, so `claim.adjudicate` is enqueued exactly once however pages interleave.
3. **Re-runnable handlers.** Ingest skips stored URLs; a page already `done` is not re-read; adjudication replaces the claim's current fields, lines and signals in one transaction.
4. **`CoreSubmission.requestId`** is unique in the database and is created before the first SOAP call. It is derived from the claim, decision, amount and officer action (`deriveRequestId`). Every retry of that push sends the same RequestId, and the core treats a repeated RequestId as the same submission. A crash between "core accepted" and "we recorded it" is resolved by reconcile, not by a second decision.

## Money as integer paise

Every amount in the database and the rules engine is an integer number of paise (`*Paise` columns; `toPaise`, `fromPaise`, `formatInr` in `src/lib/money.ts`). Rupee floats appear only at the boundaries: the model's extraction (converted once) and the grader's `payable_amount` (divided by 100 on the way out). Proportional deductions compute a ratio, round each line half-up to the rupee as gold requires, and add integers. No sum is ever a float.

## Versioned adjudications

Each run of `claim.adjudicate` appends an `Adjudication` row with `engineVersion`, `rulesetVersion`, decision, payable, billed, lines, steps and citations. Older rows are kept. The claim's current `LineItem`, `ExtractedField` and `FraudSignal` rows are replaced in the same transaction to reflect the latest run. A policy change ships as a new ruleset version (see `rollout.md`), so an officer or auditor can see which rules produced which number, and a re-run under a new ruleset sits beside the old result.

## Append-only audit events

`AuditEvent` rows record actor (`system`, `llm`, `core`, `officer:<id>`), type and payload. The database enforces append-only, not just the code:

1. Triggers reject every `UPDATE`, `DELETE` and `TRUNCATE` on `AuditEvent`.
2. `AuditEvent` and `OfficerAction` reference `Claim` with `ON DELETE RESTRICT`, so a claim that has audit history or officer actions cannot be deleted.
3. A `BEFORE INSERT` trigger chains every row: `hash = sha256(prevHash, id, claimId, actor, type, payload, createdAt)`, with writers serialised by an advisory lock and `seq` giving chain order. Every writer joins the chain, including raw SQL.
4. `bun scripts/verify-audit-chain.ts` recomputes every hash in TypeScript, checks the links, and prints the head (`seq:hash`). The table owner can disable triggers and recompute hashes, so the head should be exported daily to storage outside this database. Running the script with `--anchor seq:hash` then detects a rewrite of any row up to the anchored one, and a deleted tail.
5. The migration creates a `claims_app` role with `INSERT` and `SELECT` only on `AuditEvent`. The app and worker should connect as that role and migrations as the owner (`DIRECT_URL` in `prisma.config.ts`).

Event families written today: `claim.*` (received, files ingested, adjudicated, opened, assigned, retried, resubmitted), `page.extract_failed`, `core.*` (policy fetched, submitted, submit failed, push refused, reconciled, mismatch), `officer.*` (approve, override, undo, reopen, sign-off, query raised and closed, refer, signal dismissed), `chat.asked`, `auth.*`, `user.*`, `audit.exported` and `job.dead`.

## How every field links to its source page

`Page` rows are keyed by document and page index. Page reading works on exactly one page, so everything it returns belongs to that `pageId`. `mergeFacts` keeps the `pageId`, box and quote on every `Sourced` value and every `FactLine`. `processClaim` writes them to `ExtractedField.pageId/bbox/sourceText` and `LineItem.pageId/bbox/sourceText`. The claim view draws the box on the page image. The workbench resolves a field to its page, and the page to its document bytes, all in the same database.

## What is kept out of the LLM, and how an officer can trust a number

Both are answered with diagrams and code pointers in [how-it-works.md](how-it-works.md#5-what-the-model-does-and-what-code-does) and [walkthrough.md](walkthrough.md).

## Known gaps

1. The eval hook resubmits a claim that previously failed by keeping the claim row and deleting only its documents and jobs, so the failed run's audit events stay. The `claims_app` role exists after migration, but it has no login and the deployment still connects as the owner; switching `DATABASE_URL` to a `claims_app` login is a deployment step.
2. LLM clause interpretation is a seam only (`interpretClause` returns `null`). Applicability is decided by deterministic keyword rules.
3. The on-prem compose (`docker-compose.onprem.yml`) runs Postgres and the app; it does not include a self-hosted model endpoint. Model calls go to `ANTHROPIC_BASE_URL`.
4. GetPolicy returns no remaining sum-insured balance, so the 1.3 cap uses the full sum insured.
5. PDFs that are not single-image scans show "open the original file" instead of a rendered page in the claim view.

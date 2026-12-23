# Decisions

The main design decisions, each with the context, the choice and what it costs. Numbers come from the eval results in [evals/results/](../evals/results/) and the PR descriptions (#1 to #19).

| # | Decision | One-line reason |
|---|---|---|
| 1 | [Deterministic money](#1-deterministic-money) | Same input, same rupee, explainable line by line |
| 2 | [Fail safe to query](#2-fail-safe-to-query) | When unsure, ask an officer; never guess |
| 3 | [Integer paise](#3-integer-paise-and-per-line-rounding) | No float drift; gold needs per-line half-up rounding |
| 4 | [Rules as versioned data](#4-rules-as-versioned-data) | A policy change is a reviewable diff with evals |
| 5 | [Rule profiles: gold and irdai-strict](#5-rule-profiles-gold-and-irdai-strict) | Match the gold set without hiding where it departs from IRDAI rules |
| 6 | [Officer in the loop, enforced at the push](#6-officer-in-the-loop-enforced-at-the-core-push) | IRDAI does not allow outsourcing claim decisions |
| 7 | [Postgres job queue, QStash carries ids only](#7-postgres-job-queue-qstash-carries-only-job-ids) | Serverless limits, retries in SQL, no claim data leaves India through the queue |
| 8 | [Append-only, hash-chained audit](#8-append-only-hash-chained-audit-log) | Tamper evidence enforced by the database |
| 9 | [Opt-in eval hook protections](#9-eval-hook-exact-contract-opt-in-protections) | Keep the grader contract exact; harden only when configured |
| 10 | [Data residency stance](#10-data-residency-synthetic-data-only-until-inference-runs-in-india) | Storage in Mumbai; inference must move to an India endpoint before real claims |
| 11 | [Extraction cost and latency settings](#11-extraction-cost-and-latency-settings) | Medium effort, scans as images, one page per job |
| 12 | [Source boxes on every field and line](#12-source-boxes-on-every-field-and-line) | About ₹2.8 more per claim, bought for officer trust |
| 13 | [Document bytes in Postgres](#13-document-bytes-in-postgres) | One place to secure, back up and delete |
| 14 | [Grounded chat that refuses without a source](#14-officer-chat-grounded-on-one-claim) | An answer without a citation is not shown |
| 15 | [Signal tuning from evidence](#15-fraud-signals-tuned-to-the-gold-evidence) | Flag what gold calls fraud; show the rest as notices |

## 1. Deterministic money

- **Context.** The brief asks for deterministic rules plus LLM clause interpretation. Gold payables depend on rule order (CLM013) and per-line rounding (CLM015, CLM019).
- **Decision.** The model reads pages. All arithmetic, rule order, thresholds, waiting periods, fraud checks and the proposed decision are TypeScript (`src/lib/adjudication/engine.ts`). The clause-interpretation seam (`clause-reasoning.ts`) may only pick a clause and quote it; it never returns money.
- **Trade-off.** Unusual line descriptions that keyword rules cannot place need either a new rule or the (not yet enabled) clause seam. The seam is off today because the deterministic rules cover all 20 gold claims, and every model answer it accepts must quote the clause verbatim.

## 2. Fail safe to query

- **Context.** Model output, documents and the core can each be wrong or hostile (`docs/reviews/security.md` H2, H3, M5).
- **Decision.** Any of these makes the claim a `query` with the payable still computed: a page that could not be read, a bill read with confidence below 0.7, text addressed to an automated reader, a citation that is not verbatim, a missing member record or ruleset, an unknown claim type. `queryReasons` classifies each one as `internal_review`, `document_deficiency` or `system`, and only document deficiencies can produce a member letter.
- **Trade-off.** More claims reach an officer than strictly necessary. In the pilot that is the right direction; thresholds are ruleset numbers and can move with evidence.

## 3. Integer paise and per-line rounding

- **Decision.** Every amount is an integer number of paise (`src/lib/money.ts`). Pro-rated lines are computed with BigInt and rounded half-up to the rupee per line, then summed. Rupee values exist only at the model boundary and in the hook response.
- **Evidence.** CLM010 and CLM015 rule out rounding only the total; CLM008 rules out floor; CLM005 and CLM019 rule out ceiling.

## 4. Rules as versioned data

- **Decision.** Plans, clause text, room limits, non-payables, exclusions, waiting periods, sub-limits, co-pays and claim types are data in `src/lib/adjudication/policies.ts`. The engine knows only the rule shapes. `RULESET_VERSION` and `ENGINE_VERSION` are stored on every adjudication, and older adjudications are kept.
- **Why.** The brief's change request (a new claim type and a new co-pay rule) becomes a data edit, a version bump and eval cases. See [walkthrough.md](walkthrough.md#3-how-the-change-request-is-handled).
- **Not done.** Effective dates per ruleset version (adjudicate by admission date) are described in [rollout.md](rollout.md#6-change-management-for-policy-changes) but not built; one version is in force at a time.

## 5. Rule profiles: gold and irdai-strict

- **Context.** Some gold conventions differ from a strict reading of IRDAI rules (`docs/reviews/legal.md` F4, F6): removing unlisted non-payables, gloves, proportionate deduction on ICU, an unknown sum-insured balance.
- **Decision.** A `RuleProfile` holds those switches. `gold` (default) reproduces CLM001 to CLM020 exactly; `irdai-strict` is the setting proposed for a real deployment. A non-default profile is appended to the ruleset version (`SMART@2026-12-23.2+irdai-strict`). Details: [adjudication.md](adjudication.md#rule-profiles).
- **Trade-off.** Under `irdai-strict` every claim queries until GetPolicy returns a remaining balance, which it does not today.

## 6. Officer in the loop, enforced at the core push

- **Decision.** `pushDecision` (`src/lib/core/push.ts`) refuses to call the core unless an officer approve or override is in force on the latest adjudication. A rejection, or an amount above the officer's approval limit, also needs a sign-off by a different team lead (standing in for the Claims Review Committee). A query is never sent. Each decision waits 10 s before the push so the officer can undo it.
- **Amendments.** The RequestId is derived from the claim, decision, amount and the officer action. Retries of one push reuse it (idempotent at the core); a reopened and changed decision gets a new one and the remark "Amends core ref N". Reconcile reads GetClaimStatus 60 s later and audits any mismatch.

## 7. Postgres job queue, QStash carries only job ids

- **Context.** Vercel functions stop at 300 s; a 40-page claim does not fit in one call. QStash is not hosted in India.
- **Decision.** Job state (kind, payload, attempts, backoff, lock, error) lives in the Postgres `Job` table. QStash delivers only `{jobId}`. One page per job, so pages run in parallel and a failed page retries alone. A conditional update claims each job, so a doubled delivery runs once. A sweep every minute re-dispatches lost jobs. Locally and on-prem, with no `QSTASH_TOKEN`, the same jobs run in-process. QStash flow control caps concurrent page reads at 8 (`QSTASH_LLM_PARALLELISM`).
- **Trade-off.** Two moving parts instead of one, in exchange for retries and failures being queryable next to the claim and no claim data in the queue provider.

## 8. Append-only, hash-chained audit log

- **Decision.** Database triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on `AuditEvent`; claims with audit history cannot be deleted (`ON DELETE RESTRICT`); each row's hash covers the previous hash, so any rewrite breaks the chain. A `claims_app` role can only insert and read. `bun scripts/verify-audit-chain.ts` and the Audit page verify the chain; exporting the head daily to outside storage makes a full rewrite by the table owner detectable.
- **Trade-off.** Inserts are serialised by an advisory lock. At pilot volumes this is not measurable.

## 9. Eval hook: exact contract, opt-in protections

- **Context.** The hook's request and response shapes are fixed by the graders, but an open endpoint that downloads URLs is an SSRF and cost risk (`docs/reviews/security.md` C1, C2, H1).
- **Decision.** The hook is off unless `EVAL_HOOK_ENABLED=true`. Downloads always refuse private and metadata addresses and oversized files. Other protections are off until configured, so the default behaviour is exactly the contract: a capability token on `status_url`, an expiry time, allowed file hosts, allowed core hosts, reset on a changed resubmission. All are listed in `.env.example`.

## 10. Data residency: synthetic data only until inference runs in India

- **Facts.** Functions run in Vercel `bom1` (Mumbai) and Postgres in AWS `ap-south-1` (Mumbai). Page images go to the Anthropic API, which does not process in India.
- **Decision.** The hackathon deployment processes synthetic claims only. `ALLOW_OFFSHORE_INFERENCE=false` blocks any call to `api.anthropic.com`, and `ANTHROPIC_BASE_URL` points the same code at an in-region gateway. The recommended path is the Amazon Bedrock India profile (`in.` model ids, routed only between ap-south-1 and ap-south-2), which offers Claude Opus 5 and Sonnet 5.6 but not Opus 5.5, so the switch needs a model change and an eval re-run. On-prem (`make onprem-up`) keeps everything else on Starr's host. Details: [data-residency.md](data-residency.md).

## 11. Extraction cost and latency settings

- **Medium effort by default.** `low-first` (read at low effort, re-read failing pages at medium) was measured on CLM001 and CLM008 and came out about 12% more expensive with a warm cache, because these pages use few thinking tokens at medium. It remains a switch (`EXTRACTION_EFFORT`).
- **Scans as images.** A PDF page that is exactly one JPEG (all 144 pack PDFs) is sent as an image block: about ₹1 more per claim, but read at full resolution, and box coordinates map onto the image the officer sees.
- **Streaming and deadlines.** Requests stream, with a 60 s timeout, a 140 s deadline per call and one SDK retry, so a stuck call never holds a job past its lock.
- **Result.** ₹11.06 per claim and p50 12.8 s per claim through the hook. All model cost in that run is page reading; adjudication takes about 31 ms.

## 12. Source boxes on every field and line

- **Decision.** The model returns a box and the printed text for key fields and every bill line. The claim view outlines it on the page, marked "approximate".
- **Cost.** About 290 more output tokens per page: ₹8.30 to ₹11.06 per claim across the full set (+33%), and about 9% more page latency on a 3-claim sample. Accuracy was unchanged (F1 0.990, 196/196 lines).
- **Why it is worth it.** The officer's question is "where does this number come from". An outlined region answers it without reading the page.

## 13. Document bytes in Postgres

- **Decision.** Raw files and split pages are stored in the same Mumbai database as everything else, not in a separate object store.
- **Trade-off.** Storage is roughly twice the uploaded size and grows with volume (sizing in [onprem.md](onprem.md#hardware-sizing-for-40000-claims-a-month)). In exchange there is one place to secure, back up, retain and delete.

## 14. Officer chat grounded on one claim

- **Decision.** The chat context is read only by the claim's id; references to other claims are removed. Document text is passed as delimited untrusted data. Answers must cite a page `[p3]` or a clause `[§4.1]` of this claim; text is held back until a valid citation arrives, and an uncited answer is replaced by "No source found in this claim's documents." Each question is logged with its cost and audited. Chat never changes a decision.

## 15. Fraud signals tuned to the gold evidence

- **Decision.** The four graded flags are deterministic checks with evidence. A bill page submitted twice inside one claim (CLM007, CLM019) is counted once and shown as a low notice, not flagged, because gold treats it that way. Byte hashes are stored but are not the duplicate test, since the gold duplicates are byte-different and pixel-identical. A one-letter name difference on a handwritten page is a low "spelling variant" notice, not a mismatch (PR #18, after the CLM009 false alarm in the first hook run). The workbench calls them "signals needing review", never "fraud".

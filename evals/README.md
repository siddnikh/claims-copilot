# Evals

The runner scores the claims copilot against the 20 gold claims plus any extra cases in `evals/cases/`. Every run writes `evals/results/<timestamp>-<mode>.json` (everything, per claim) and a `.md` summary next to it.

## Reproduce

```bash
make eval-fake                      # offline, free, deterministic; also runs inside `bun test src`
make eval                           # live: prints the page count and estimated cost, spends nothing
make eval ARGS=--yes                # live: real Claude extraction (needs ANTHROPIC_API_KEY and `make data`)
bun scripts/eval.ts --url http://localhost:3000 --yes --run-tag r1   # through the grader hook
```

`make eval-fake` passes `--gate`, so it exits 1 if any case's decision, payable or fraud flags differ from expected. Fields are reported but not gated, because of the CLM016 caveat below.

Options (also listed at the top of `scripts/eval.ts`):

| Option | Meaning |
| --- | --- |
| `--gold <path>` | Gold set file, default `data/gold/gold_set_20.json` |
| `--cases <dir>` / `--no-cases` | Extra case files, default `evals/cases` |
| `--only CLM001,CLM008` | Run a subset |
| `--usd-to-inr <rate>` | Conversion for ₹ cost, default 85 (or `USD_TO_INR` env) |
| `--pack <dir>` | Unzipped claims pack, default `data/pack` |
| `--members fixtures\|core` | Live mode: member records from `data/fixtures` or the SOAP core (default: core when `CORE_SOAP_URL` is set) |
| `--effort`, `--concurrency` | Live extraction effort and pages read in parallel per claim |
| `--files-base-url <url>` | Url mode: where the server downloads `<claim>/<file>`; without it the runner serves the pack on 127.0.0.1 |
| `--run-tag <tag>` | Url mode: sends `CLM001-<tag>` so a rerun creates fresh claims (the hook returns the stored result for a claim id it has seen) |
| `--no-db` | Url mode: do not read timings and cost from `DATABASE_URL` |
| `--gate`, `--no-write`, `--out <dir>` | Fail on misses; skip or redirect result files |

## Modes

| Mode | What runs | Cost | Timings come from |
| --- | --- | --- | --- |
| `fake` | Gold annotations stand in for page reading. Each annotated page goes through the real extraction normaliser (dates printed day-first, as a model would), then the real merge, fraud checks and rules engine. No database, no network. | Free | In-process clock (sub-millisecond, so latency numbers mean nothing here) |
| `live` | The real pipeline in-process, without the database: pack files are split into pages, each page is read by Claude (`extractPageWithModel`, same retries as the job), the member record comes from the SOAP core, then merge, fraud and adjudication. | Real tokens; requires `--yes` after an estimate | In-process clock per step; cost from the same `LlmCall` records the pipeline logs |
| `url` | The deployed path end to end: `POST /api/eval/claims`, then poll `status_url`, exactly as the graders do. | Whatever the server spends; requires `--yes` | `Job.startedAt/finishedAt` and `Claim.receivedAt/readyAt` from `DATABASE_URL` when it is the server's database, otherwise client wall clock only |

In every mode claims run one after another, and the cross-claim duplicate check sees the claims already run. Fake and live keep those in memory; url mode uses the server's database, so point the server at a fresh one (`docker exec india_ai_open-db-1 createdb -U claims claims_eval`, `DATABASE_URL=.../claims_eval bunx prisma migrate deploy`) or a rerun will flag the earlier run's bills as duplicates.

Fake mode tests merge, fraud and adjudication, not the model. Extraction quality comes only from `live` or `url`, and `scripts/extract-gold.ts` gives a page-level extraction scorecard (classification per page, raw model output).

## Metrics

All scoring rules are in `src/lib/evals/normalize.ts` and `src/lib/evals/metrics.ts`, separate from the pipeline's own normalisers so a normaliser bug cannot hide itself.

1. **Field precision, recall and F1** for `patient_name`, `admission_date`, `discharge_date`, `diagnosis` and `total_billed`, per field and micro-averaged. A correct value counts as a true positive. A wrong value counts as both a false positive and a false negative. A missing value counts as a false negative only. Matching rules:
   - Names: case, punctuation, accents and spacing ignored; a leading honorific (Mr, Mrs, Smt, Shri, Dr, ...) dropped.
   - Dates: `YYYY-MM-DD`, or day-first `DD/MM/YYYY`, `DD-MM-YYYY`, `DD.MM.YYYY`; impossible dates never match.
   - Diagnosis: ICD-10 codes, bracketed text, case and punctuation dropped, plus the filler words of, the, a, an, and, with, left, right, acute. It matches when every remaining gold word appears in the prediction ("Senile cataract, right eye" matches "Cataract"), or when the two strings are at least 85% similar by edit distance (one OCR typo in "Pneumonia"). A prediction missing a gold word does not match ("Dengue" does not match "Dengue fever").
   - Total billed: within ₹1.
2. **Line-item recall**: bill line amounts matched to the paisa against the annotation's lines, each gold line claimed at most once; extra predicted lines are counted separately. Needs an annotation (fake, live) or database access (url).
3. **Payable amount**: absolute error in ₹ per claim (mean, p95, max), and the exact-match rate (error under half a paisa).
4. **Decision accuracy** and a confusion matrix, rows expected and columns predicted; `none` means the claim produced no decision (failed or timed out).
5. **Fraud flags**: precision and recall per flag and micro-averaged over (claim, flag) pairs, plus the number of claims whose flags match exactly. The gold set does not list flags, so `data/gold/fraud_flags.json` records them: CLM008 `total_mismatch`, CLM016 `impossible_dates`, all others none. CLM007 and CLM019 repeat a bill page inside the claim; gold dedupes them and does not call it fraud.
6. **₹ cost per claim**: the sum of `costUsd` over model calls (token usage priced in `src/lib/llm.ts`), times `--usd-to-inr` (default ₹85 per USD), divided by claims scored. Also split by step, with token totals.
7. **Latency per step** (n, mean, p50, p95, max in ms): download (fetching and splitting files, or the `claim.ingest` job), page extraction (per page), adjudication (member fetch, merge, fraud, rules; or the `claim.adjudicate` job) and total per claim. Percentiles are nearest-rank.

## What a result records

`meta` in each JSON result holds the mode, start and finish times, git commit and whether `src`, `scripts`, `data/gold` or `evals/cases` had uncommitted changes, the gold set path and sha256, every case file with its sha256, the ruleset and engine versions, the extraction model and effort, the url target and the USD to INR rate. Per claim it also records the ruleset version the adjudication used. Two results are comparable when their gold and case hashes match.

## Adding change-request cases

A change request (a new claim type, a new co-pay rule) ships with cases that show the new behaviour. Add a JSON file to `evals/cases/`; it is picked up automatically, after the gold set, in file-name order. Files starting with `_` are skipped.

Each file is an array of rows in the gold set's shape (`claim_id`, `decision`, `payable_amount`, `patient_name`, `admission_date`, `discharge_date`, `diagnosis`, `total_billed`, and optionally `reason` and `policy_clauses`). Optional extra fields:

| Field | Meaning |
| --- | --- |
| `annotation` | Repo-relative path of an annotation in the `data/gold/annotations` shape. Fake mode replays it instead of reading pages, and line-item recall uses its lines. Without one, fake mode reports the case as failed. |
| `files` | Pack-relative paths (`CLM002/scan_04.pdf`) or URLs for live and url modes. Default: the annotated claim's files from `data/gold/claims_index.json`. |
| `policy_number` | Default: from the annotation or the claims index. |
| `claim_type`, `network` | Default `inpatient` and `true`. A new claim type is exercised by setting `claim_type`. |
| `fraud_flags` | Expected flags, default none. |
| `note` | Why the case exists and how its expected values were derived. |

Example, `evals/cases/example-duplicate-bill.json`: CLM002's documents resubmitted as `EX-DUP-001`. Because CLM002 runs first, the bill is already on file, so the expected answer is `query` with `duplicate_bill` and the computed payable of ₹29,900.

For a new co-pay rule, copy an annotation to `evals/cases/annotations/<id>.json`, change what the rule depends on (the member's plan or age in `member`, the claim's `claim_type`), and write the expected payable worked out by hand from the new clause, not from the engine's output. Update the gold expectations of existing claims only if the change request says their payable changes, and say so in the changelog. Then run `make eval-fake`, commit the new result in `evals/results/`, and update the baseline below.

## Latest baseline

Headline: `results/2026-12-23T16-25-53-569Z-url.md`, url mode (the real grader hook, fresh database, sandbox core), commit 5eedf84, ruleset 2026-12-23.2, engine 1.2.0, `claude-opus-5-5` at medium effort, 21 cases (20 gold plus `EX-DUP-001`).

| Metric | Value |
| --- | --- |
| Field F1, micro over 5 fields | 0.990 (discharge_date 0.952, others 1.000) |
| Line-item amount recall | 100% (196/196, 0 extra) |
| Payable exact match | 100% (21/21), mean abs error ₹0 |
| Decision accuracy | 100% (21/21): 6 approve, 12 partial, 3 query |
| Fraud flags | precision 1.000, recall 1.000; 21/21 claims with exactly the expected flags |
| Cost per claim | ₹11.06 ($0.1302 at ₹85/USD), all page extraction |
| Latency per claim | p50 12.8 s, p95 15.0 s; page extraction p50 4.5 s, p95 14.1 s per page; adjudication p50 31 ms |

The one field miss is a gold caveat, not a bug: CLM016's gold discharge date (2026-10-17) is the untampered one and appears on no document; every page shows the tampered 2026-10-14, which is what makes it an `impossible_dates` query.

### History

| Result | Mode | Commit | What it showed |
| --- | --- | --- | --- |
| `results/2026-12-23T15-05-17-738Z-fake.md` | fake | a920f51 | First offline baseline: all decisions, payables and flags exact with perfect reads. `make eval-fake` on 5eedf84 still gives the same numbers. |
| `results/2026-12-23T15-21-33-708Z-live.md` | live | 2124c5c | First run with real Claude extraction: 21/21 decisions and payables, ₹8.30 per claim, p50 14.7 s. Before source boxes (PR #14), which added about ₹2.8 per claim. |
| `results/2026-12-23T16-08-28-183Z-url.md` | url | a764be8 | First run through the hook: 20/21. CLM009 was flagged `name_age_mismatch` because a handwritten prescription read "Chavhan" for "Chauhan". Fixed in PR #18 (one-letter variants on handwritten pages are a low-severity notice). |
| `results/2026-12-23T16-25-53-569Z-url.md` | url | 5eedf84 | Current headline, above. |

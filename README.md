# Starr Claims Copilot

A claims copilot for Starr Health, built for India AI Open Round 2 ([brief](docs/brief.md)). Starr officers read 10 to 40 pages per claim and apply policy rules by hand, so turnaround is 4 days. The copilot reads each claim's documents with a vision model, prices the claim with deterministic, versioned policy rules (every line carries a reason and a clause), raises fraud and quality signals with evidence, and gives an officer a proposal in which every number links to its source page. The officer approves or overrides it with a reason, and the decision is pushed to Starr's legacy SOAP core system. No model computes money, and nothing reaches the core without an officer.

## Results

Measured through the real grader hook (`POST /api/eval/claims`) on a fresh database, on the 20 gold claims plus one planted duplicate: [evals/results/2026-12-23T16-25-53-569Z-url.md](evals/results/2026-12-23T16-25-53-569Z-url.md).

| Metric | Result |
|---|---|
| Decision accuracy | **21/21** (6 approve, 12 partial, 3 query) |
| Payable amount | **21/21 exact**, ₹0 mean and max error |
| Fraud flags | precision **1.000**, recall **1.000** (duplicate bill, impossible dates, total mismatch) |
| Field F1 (patient, admission, discharge, diagnosis, total billed) | **0.990**. The only miss is CLM016's discharge date, which no document prints (the documents carry the tampered date that makes it a fraud query) |
| Bill line items | 196/196 amounts found, 0 extra |
| Cost | **₹11.06 per claim** (`claude-opus-5-5`, medium effort) |
| Latency per claim | p50 **12.8 s**, p95 15.0 s |

Earlier runs, including the first hook run's one miss (fixed in PR #18), are listed in [evals/README.md](evals/README.md#history). `make eval-fake` reruns the offline gate for free.

## Architecture

```mermaid
flowchart LR
  A["Ingestion<br/>grader hook or officer upload<br/>safe download, split pages"] --> B["Job queue<br/>Postgres Job table<br/>QStash or in-process"]
  B --> C["Extraction<br/>vision model, one job per page<br/>fields, lines, boxes, quotes"]
  C --> D["Merge<br/>claim facts, each with<br/>its source page"]
  D --> E["Fraud signals<br/>deterministic checks<br/>with evidence"]
  E --> F["Rules engine<br/>deterministic, versioned<br/>reason and clause per line"]
  F --> G["Officer workbench<br/>queue, claim view,<br/>approve or override"]
  G --> H["SOAP core adapter<br/>sessions, retries, RequestId,<br/>amend, reconcile"]
  F -.-> I["Audit chain and evals"]
  G -.-> I
  H -.-> I
```

More diagrams (claim lifecycle, hook sequence, payable waterfall) are in [docs/how-it-works.md](docs/how-it-works.md).

## Status against the brief

| Requirement | Where it lives | State |
|---|---|---|
| **M1** Discovery, architecture, rollout, residency | [rollout.md](docs/rollout.md), [architecture.md](docs/architecture.md), [data-residency.md](docs/data-residency.md), [compliance.md](docs/compliance.md) | Done. Data stays in Mumbai except model inference; real claims are blocked until inference runs in India (Bedrock India profile or on-prem gateway) |
| **M2** Ingestion: multi-file, page classes, extraction, async with retries and progress | `src/lib/pipeline`, `src/lib/extraction`, `src/lib/queue` | Done. One job per page, retries with backoff, progress per stage, unreadable pages become a query |
| **M3** Adjudication: room rent, proportionate deduction, co-pay, sub-limits, waiting periods, non-payables, reason per line | `src/lib/adjudication` ([adjudication.md](docs/adjudication.md)) | Done, deterministic. The LLM clause-interpretation seam with a verbatim-citation check is built and tested but returns nothing today; keyword rules cover all gold claims |
| **M4** Fraud: duplicates across claims, impossible dates, total mismatch, name or age mismatch | `src/lib/fraud` | Done, with evidence per signal, plus trust signals (unreadable page, injected instructions, low confidence) |
| **M5** Workbench: queue, field to source page, approve or override with logged reason, turnaround metrics | `src/app/(app)`, `src/components/claim` | Done. Boxes drawn on the page, sign-off for rejections, undo window, letters, metrics with drill-down |
| **M6** Core: SOAP adapter, sessions, retries, idempotency, push and reconcile | `src/lib/core` | Done. RequestId bound to the officer action; amendments after reopen; reconcile audits mismatches |
| **M7** Change request: new claim type and co-pay rule, changelog, evals | `src/lib/adjudication/policies.ts`, `evals/cases/` | **Content not received yet.** Both are ruleset data; [how a change request ships](docs/walkthrough.md#3-how-the-change-request-is-handled) |
| **G1** Reproducible evals: field F1, payable error, decision accuracy, ₹ per claim, latency per step | `scripts/eval.ts`, `src/lib/evals`, [evals/README.md](evals/README.md) | Done. Fake, live and hook modes; results record commit, ruleset and gold hashes |
| **G2** Audit trail of every automated and human decision | `src/lib/audit.ts`, `/audit` | Done. Append-only and hash-chained in the database; `bun scripts/verify-audit-chain.ts` |
| Bonus: Docker Compose on-prem | `docker-compose.onprem.yml`, `Dockerfile`, [onprem.md](docs/onprem.md) | Done |
| Bonus: officer chat grounded on one claim | `src/lib/chat`, Ask tab in the claim view | Done. Every answer cites a page or clause, or is refused |
| Bonus: handwritten Hindi | `src/lib/extraction/prompt.ts`, `normalize.ts` | Partial. The prompt reads Devanagari and transliterates names, and Devanagari digits are converted, but no Hindi page appears in the gold set, so it is not measured |

## Quickstart

Needs Bun and Docker.

```bash
make setup        # install, create .env from .env.example, start Postgres, migrate
                  # then set SESSION_SECRET in .env (openssl rand -base64 32)
make dev          # Postgres plus the Next.js dev server on http://localhost:3000
make test         # unit and integration tests
make eval-fake    # offline eval of the gold set; fails on any decision, payable or flag miss
```

| Task | Command |
|---|---|
| Fill a local database with demo activity (users, decided and open claims, one gold claim) | `make seed-workbench PASSWORD="<12+ chars>"` |
| Demo claims in every queue state, with invite links | `bun scripts/seed-demo.ts` |
| Create an admin | `make admin EMAIL=you@example.com NAME="Full Name"` |
| Download the 60-claim pack | `make data` |
| Live eval with real extraction (prints the estimated cost first) | `make eval`, then `make eval ARGS=--yes` |
| Eval through the grader hook | `bun scripts/eval.ts --url http://localhost:3000 --yes` |
| On-prem install | `cp .env.onprem.example .env.onprem`, fill it in, `make onprem-up` |
| Lint, typecheck and tests | `make check` |

`make help` lists every target. All configuration is in [.env.example](.env.example), with a comment on each variable.

## Read more

| If you want | Read |
|---|---|
| The system in diagrams | [docs/how-it-works.md](docs/how-it-works.md) |
| The three walkthrough answers and a 5-minute demo | [docs/walkthrough.md](docs/walkthrough.md) |
| Why it is built this way | [docs/decisions.md](docs/decisions.md) |
| Every document, one line each | [docs/README.md](docs/README.md) |
| Product, design and stack context for contributors | [ctx/](ctx/) |

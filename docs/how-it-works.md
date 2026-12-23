# How it works

The copilot in four pictures: the life of a claim, the path a grader's request takes, how the payable amount is built, and which steps a model does versus plain code. For component details see [architecture.md](architecture.md); for the reasoning behind each choice see [decisions.md](decisions.md).

## 1. The pipeline at a glance

```mermaid
flowchart LR
  IN["Intake<br/>grader hook or officer upload"] --> Q["Postgres job queue<br/>QStash or in-process"]
  Q --> EX["Page reading<br/>vision model, one job per page"]
  EX --> MG["Merge facts<br/>each value keeps its page and box"]
  MG --> FR["Fraud checks<br/>deterministic"]
  FR --> RE["Rules engine<br/>deterministic, versioned ruleset"]
  RE --> WB["Officer workbench<br/>verify, approve or override"]
  WB --> CORE["SOAP core adapter<br/>push, amend, reconcile"]
  RE -.-> AU["Audit chain and evals"]
  WB -.-> AU
  CORE -.-> AU
```

## 2. Claim lifecycle

A claim has two independent pieces of state. `Claim.status` tracks the machine work (reading and pricing). `Claim.workflowState` plus the officer's actions track the human work. The grader only sees `status`.

### Machine state (`Claim.status` and `Claim.stage`)

```mermaid
stateDiagram-v2
  [*] --> queued: POST /api/eval/claims or officer upload
  queued --> processing: claim.ingest starts
  state processing {
    [*] --> downloading
    downloading --> reading_pages: files stored, one page.extract job per page
    reading_pages --> adjudicating: last page finished, exactly one job wins
    adjudicating --> [*]
  }
  processing --> ready: decision and payable stored
  processing --> failed: a job ran out of attempts
  failed --> queued: officer Retry, or the grader resubmits the claim_id
  ready --> [*]
```

Progress is written as a percentage: 5 while downloading, 15 to 75 while pages are read, 80 adjudicating, 100 ready. A page that fails four times is marked failed and the claim still goes to `ready`, but as a `query` with a `page_unreadable` signal, so it can never be priced silently on missing pages.

### Officer and core state (`workflowState`, `OfficerAction`, `CoreSubmission`)

```mermaid
stateDiagram-v2
  [*] --> in_review: claim is ready
  in_review --> awaiting_documents: officer raises a query letter
  awaiting_documents --> in_review: documents received
  in_review --> referred: refer to medical, SIU or lead
  referred --> decided: approve or override
  in_review --> decided: approve, or override with reason
  in_review --> pending_signoff: reject, or amount above approval limit
  pending_signoff --> decided: a different team lead signs off
  pending_signoff --> in_review: team lead returns it with a note
  decided --> in_review: undo within 10 s, nothing sent
  decided --> pushed: core.push after the undo window
  pushed --> reconciled: core.reconcile 60 s later, GetClaimStatus
  reconciled --> in_review: team lead reopens
  reconciled --> [*]
```

`in_review` is `workflowState = none` with no decision in force. After a reopen, the next decision is sent as an amendment: a new RequestId bound to the new officer action, with the remark "Amends core ref N". Code: `src/lib/claims/decisions.ts` (transitions) and `src/lib/core/push.ts` (push gate, amendment, reconcile).

## 3. The grader hook path

`POST /api/eval/claims` and `GET` on the returned `status_url`, exactly as specified in the brief. The hook is off unless `EVAL_HOOK_ENABLED=true`.

```mermaid
sequenceDiagram
  autonumber
  participant G as Grader
  participant H as Hook route
  participant DB as Postgres
  participant W as Job runner
  participant M as Vision model
  participant C as SOAP core

  G->>H: POST claim_id, policy_number, files, network
  H->>H: hook enabled? file hosts allowed?
  H->>DB: Claim queued, audit claim.received, Job claim.ingest
  H-->>G: 202 status_url
  W->>DB: claim.ingest claimed by conditional update
  par in parallel
    W->>C: Login if needed, GetPolicy (member, plan, sum insured)
  and
    W->>W: safe download, sniff type, sha256, split PDF pages
  end
  W->>DB: Document bytes, Page rows, one page.extract job per page
  loop each page, in parallel
    W->>M: one page image
    M-->>W: doc type, fields, line items, boxes, quotes
    W->>DB: Page.extraction, progress
  end
  W->>DB: last page moves stage to adjudicating, enqueue claim.adjudicate
  W->>W: mergeFacts, detectFraud with prior-bill lookup, adjudicate
  W->>DB: one transaction: fields, lines, signals, Adjudication version, status ready
  G->>H: GET status_url
  H->>DB: read claim
  H-->>G: status ready, decision, payable_amount, fields, fraud_flags
```

Notes:

1. Repeating a POST for a `claim_id` already seen returns the same `status_url` and the stored result. A claim that failed is reset and reprocessed. With `EVAL_RESET_ON_NEW_SUBMISSION=true`, a POST with different files also resets it.
2. On Vercel, QStash delivers each job id to `/api/jobs/run`; locally and on-prem the same jobs run in-process. Job state is always in Postgres.
3. If an officer has decided the claim, the hook returns the officer's decision and amount.
4. Code: `src/app/api/eval/claims/route.ts`, `src/lib/evals/hook.ts`, `src/lib/pipeline/index.ts`, `src/lib/pipeline/process.ts`.

## 4. How the payable amount is built

The order is fixed in code (`src/lib/adjudication/engine.ts`) and was derived from the 20 gold claims (`data/gold/FINDINGS_*.md`). Changing the order changes the answer, which is why it is not left to a model.

```mermaid
flowchart TD
  A["Billed: sum of bill lines, each bill counted once"] --> B["1. Remove non-payable items at 100%, clause 5.1"]
  B --> C["2. Cap room rent at the plan's per-day limit, clause 4.1"]
  C --> D["3. Reduce nursing, doctor, surgeon, anaesthetist and OT<br/>by limit over charged rate, rounded per line, clause 4.2"]
  D --> E["4. Apply sub-limits such as cataract per eye, clause 4.3"]
  E --> F["5. Apply co-pay, clause 6.1"]
  F --> G["6. Cap at the sum insured, clause 1.3"]
  G --> H["Payable, with a reason and clause on every line"]
  W["Waiting period 3.1 or 3.2, or exclusion 5.2"] -.->|any applies| R["Every line 0, decision reject"]
```

### Worked example: CLM013 (Senior Care, cataract), ₹84,500 billed, ₹24,000 payable

| Step | Clause | Change | Running total |
|---|---|---|---|
| Billed (11 lines) | | | ₹84,500 |
| Non-payable: diet charges for attendant | 5.1 | −₹600 | ₹83,900 |
| Room rent ₹4,500/day is within the ₹5,000/day limit | 4.1 | no change | ₹83,900 |
| No proportionate deduction, because the room is within the limit | 4.2 | no change | ₹83,900 |
| Cataract sub-limit ₹30,000 per eye | 4.3 | −₹53,900 | ₹30,000 |
| Senior Care co-pay 20% | 6.1 | −₹6,000 | ₹24,000 |
| Sum insured ₹3,00,000 is not reached | 1.3 | no change | **₹24,000** (gold: ₹24,000, `partial`) |

Applying the co-pay before the sub-limit would give min(83,900 × 0.8, 30,000) = ₹30,000, which does not match gold. That is the evidence for the order.

### Second example: room cap and proportionate deduction, CLM015 (Smart, ₹10 lakh sum insured)

The room was ₹18,000/day for 4 days against a limit of 1% of the sum insured (₹10,000/day), so the proportion is 10,000 / 18,000.

| Step | Clause | Change | Running total |
|---|---|---|---|
| Billed | | | ₹97,000 |
| Non-payables: documentation ₹1,200 and attendant ₹400 | 5.1 | −₹1,600 | ₹95,400 |
| Room rent: ₹72,000 charged, paid ₹10,000 × 4 days | 4.1 | −₹32,000 | ₹63,400 |
| Nursing ₹3,200 → ₹1,778 and doctor ₹4,800 → ₹2,667, each rounded half-up to the rupee; pharmacy, diagnostics and consumables are not reduced | 4.2 | −₹3,555 | **₹59,845** (gold: ₹59,845) |

Rounding only the total would give ₹59,844. Gold confirms the per-line rounding.

All money is integer paise. The waterfall in the claim view (`src/lib/claims/provenance.ts`) is rebuilt from the stored adjudication and checks that its rows add up. If they do not, it shows a "report this claim" alert.

## 5. What the model does and what code does

| Task | Who does it | Why |
|---|---|---|
| Classify each page (bill, discharge, prescription, ID, lab, other) | Vision model | Scans, phone photos, handwriting and Hindi have no fixed layout |
| Read patient, dates, diagnosis, line items, printed total; give a box and a quote for each | Vision model | Same. The box and quote let an officer check the read in one click |
| Turn dates and amounts into canonical form (paise, ISO dates, Devanagari digits) | Code (`extraction/normalize.ts`) | One conversion point; no model arithmetic |
| Merge pages into claim facts; count a re-submitted bill page once | Code (`extraction/merge.ts`) | Must be identical on every run |
| Decide whether a line is non-payable | Code: keyword rules over the description. The model's category is only a fallback and is marked for the officer | A model label must not remove money silently |
| Room cap, proportionate deduction, rounding, sub-limits, co-pay, sum-insured cap | Code (`adjudication/engine.ts`) | A model can be a rupee off in ways that look right; gold needs half-up rounding per line |
| Waiting periods and the accident exemption | Code: date arithmetic, keyword and ICD-10 matching over structured fields | Free-text model notes never waive a waiting period, so injected text cannot either |
| Fraud and quality checks | Code (`fraud/checks.ts`) plus a database lookup for prior bills | Each signal carries its evidence and must replay |
| Proposed decision (approve, partial, reject, query) | Code, from the amounts and signals | Fixed rules that can be listed in a changelog |
| Whether an unusual line falls under a clause | Seam for a model (`clause-reasoning.ts`), returns nothing today | When enabled, the answer must quote the clause verbatim, can only lower or hold an amount, and sends the claim to query when unsure |
| Answer an officer's question about one claim | Model, grounded on that claim only | Every answer must cite a page `[p3]` or clause `[§4.1]`; an uncited answer is replaced by "No source found". Chat never changes a decision |
| Final decision and anything sent to the core | Officer | IRDAI does not allow claim decisions to be outsourced; the push gate enforces it |

The full argument is in [walkthrough.md](walkthrough.md#1-which-decisions-were-kept-out-of-the-llm-and-why).

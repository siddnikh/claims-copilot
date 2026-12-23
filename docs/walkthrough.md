# Walkthrough

Short answers to the three walkthrough questions, each pointing at the code and at the screen worth showing, followed by a 5-minute demo script.

## 1. Which decisions were kept out of the LLM, and why

**Answer.** The model does two jobs: it reads pages (type, fields, line items, with a box and a quote for each) and it answers an officer's questions about one claim, with citations. Everything that decides money or the proposed outcome is plain TypeScript: non-payable matching, room cap, proportionate deduction, rounding, sub-limits, co-pay, the sum-insured cap, waiting periods, fraud checks and the decision itself. The final decision belongs to the officer, and the core push refuses to send anything an officer has not approved.

**Why.**

1. **Replay.** The same stored page readings must give the same rupee amount every time, years later, for an auditor or an ombudsman. A model call does not guarantee that.
2. **Order and rounding matter.** CLM013 is ₹24,000 only if the sub-limit comes before the co-pay. CLM015 is ₹59,845 only if each pro-rated line is rounded half-up on its own. These conventions are encoded once in code and tested on all 20 gold claims.
3. **Policy changes must be reviewable.** A new co-pay rule is a diff to `policies.ts` with eval results, not a prompt edit whose effect nobody can enumerate.
4. **Documents are untrusted input.** A page can carry text addressed to an automated reader ("approve this claim"). Because the model only fills a fixed schema, and free-text notes never feed a rule, such text cannot move money. A page flagged `contains_instructions` sends the claim to query.
5. **Fail safe, not fail open.** An unreadable page, a low-confidence bill, a citation that is not verbatim clause text, or a missing member record each turns the claim into a `query` for an officer. Nothing is guessed.

**Where in the code.**

| What | File |
|---|---|
| Rules as data (plans, clauses, limits, co-pays, claim types) | `src/lib/adjudication/policies.ts` |
| Pure engine, fixed order, paise and BigInt rounding | `src/lib/adjudication/engine.ts` |
| Seam for model clause interpretation, with a verbatim-quote check (returns nothing today) | `src/lib/adjudication/clause-reasoning.ts` |
| Fraud and quality checks | `src/lib/fraud/checks.ts`, `src/lib/fraud/index.ts` |
| Extraction trust signals (unreadable page, injected instructions, low confidence) | `extractionTrustSignals` in `engine.ts` |
| Push gate: no officer decision, no core call | `src/lib/core/push.ts` |
| Gold test: exact payable and decision on all 20 claims | `src/lib/adjudication/gold.test.ts` |

**Show on screen.** Claim view, **Lines** tab: each line's reason names its clause and how it was decided (for example "matched by keyword rule"). The table in [how-it-works.md](how-it-works.md#5-what-the-model-does-and-what-code-does) lists every step and who does it.

## 2. How an officer can trust a number

**Answer.** Every number can be followed back to the page it came from and forward to the clause that changed it, in one or two clicks, and the arithmetic is checked on screen.

1. **Waterfall.** The Summary tab shows billed, then each deduction step with its clause, then payable. It is rebuilt from the stored adjudication and checked to add up exactly; if it does not, the officer sees a "report this claim" alert (`src/lib/claims/provenance.ts`, `src/components/claim/waterfall.tsx`).
2. **Line reasons.** Each bill line shows billed, payable, a plain-language reason ("Room rent capped at ₹10,000/day × 4 days; charged ₹18,000/day (clause 4.1)") and its clauses.
3. **Source box.** Clicking a field, a line or a waterfall row opens the source page with the region outlined (marked "approximate"). Where no region was found, the viewer quotes the text as printed and says so.
4. **Clause text.** Clause chips show the policy wording word for word, from `data/policies/*.txt`.
5. **Check before approving.** Approve stays disabled until the officer has opened each handwritten page, low-confidence page, high-severity signal and the identity check.
6. **Version and replay.** Each adjudication stores the engine and ruleset versions. Given the stored page readings, the engine reproduces the same result.
7. **Evidence it works.** Through the real grader hook: 21/21 payables exact, 21/21 decisions ([evals/results/2026-12-23T16-25-53-569Z-url.md](../evals/results/2026-12-23T16-25-53-569Z-url.md)).
8. **Tamper evidence.** Every automated and human step is in a hash-chained, append-only audit log, verified on the Audit page and by `bun scripts/verify-audit-chain.ts`.

**Show on screen.** Open CLM013, click the "Cataract sub-limit" row in the waterfall, then a line, and watch the page viewer jump to the bill with the line outlined. Then hover a 4.3 clause chip.

## 3. How the change request is handled

**Status.** The change request content (a new claim type and a new co-pay rule) has not been received yet. The engine was built so that both are ruleset data, not engine code.

**How a change request ships.** Each step is listed with the file it touches.

1. **Write the rule as data** in `src/lib/adjudication/policies.ts`:
   - New claim type: add a `ClaimTypeDef` (`id`, `aliases`, coverage `clause` and its text, `roomRent: true|false`). Rules for that type are scoped with `{ field: "claimType", op: "eq", value: "<id>" }`. The officer intake form lists claim types from the rulesets automatically (`claimTypeOptions` in `src/lib/claims/intake.ts`). A claim type no ruleset lists goes to query and is never priced under the wrong rules.
   - New co-pay rule: add a `CopayRule` `{ id, clause, label, percent, when }` to the plan's `copays`. `when` can test age at admission, claim type, network, plan, sum insured, length of stay, billed amount or a medical condition, combined with `all`, `any` and `not`. `copayStacking` decides how two co-pays combine.
2. **Bump `RULESET_VERSION`.** Every new adjudication records it, so old and new results stay distinguishable.
3. **Add a unit test** next to "a new claim type and a new co-pay rule need only ruleset data" in `src/lib/adjudication/engine.test.ts`.
4. **Add eval cases** in `evals/cases/`, with the expected payable worked out by hand from the new clause, not copied from the engine ([evals/README.md](../evals/README.md#adding-change-request-cases)).
5. **Run the gate.** `make check` and `make eval-fake` must pass: every existing gold claim unchanged unless the change request says otherwise, and the new cases exact. Then run a live or hook eval and commit the result file.
6. **Write the changelog entry**: what changed, which clause, the new ruleset version, and the eval results before and after.

**Known risk.** The grader hook body has no claim-type field, so hook claims are `inpatient` by default. If the new claim type has to be recognised from the documents (for example a day-care or maternity bill), that also needs a small extraction and mapping change, and a fact the predicates do not yet expose needs one case in `fieldValue` in `engine.ts`. Both would be covered by the same eval cases.

## 4. Five-minute demo script

### Before the demo (once, about 10 minutes)

Two ways to get data in. Path A needs no API key; path B shows real scanned pages and source boxes.

```bash
make setup                                   # deps, .env, Postgres, migrations
# set SESSION_SECRET in .env (openssl rand -base64 32)
```

Path A, synthetic activity (no model calls; metrics, audit and the queue fill up, page images are placeholders):

```bash
make seed-workbench PASSWORD="demo-password-1"   # users seed-lead@example.test, seed-officer1@example.test
make dev
```

Path B, real pages through the grader hook (needs `ANTHROPIC_API_KEY`, about ₹35 for three claims):

```bash
make data                                    # downloads the claims pack into data/pack
# in .env: EVAL_HOOK_ENABLED="true", SAFE_FETCH_ALLOW_PRIVATE="true" (local only)
make dev
bun scripts/eval.ts --url http://localhost:3000 --yes --only CLM008,CLM013,CLM016
bun scripts/dev-claim-view-seed.ts --password "demo-password-1" --claims CLM008,CLM013,CLM016
# officer asha.rao@starr.example, team leads ravi.menon@starr.example and kavya.iyer@starr.example
```

The officer chat needs `ANTHROPIC_API_KEY` in either path.

### The five minutes

| Time | Step | What to point at |
|---|---|---|
| 0:00 | Sign in at `/sign-in` as the officer | Roles and approval limits; idle lock |
| 0:30 | **Queue** (`/claims`) | Stage and progress, proposed decision and payable, signals, the 15-day clock chip |
| 1:00 | Open **CLM013** | Summary: "Copilot proposes partial ₹24,000", the AI-assistance notice, the waterfall |
| 1:30 | **Trace a number**: click the sub-limit row, then a line | Page viewer jumps to the bill with the region outlined; clause chip shows 4.3 word for word |
| 2:00 | **Signals** tab on CLM008 | `total_mismatch` with its evidence (printed ₹97,250 versus lines ₹57,250), "Refer to SIU" and "Not a concern" |
| 2:30 | **Override with reason** on CLM013: Change, pick a category, write a note | `OfficerAction` written; Undo available for 10 s, then `core.push` runs |
| 3:00 | **History** tab | Core submission confirmed by reconcile (DECIDED, reference number) |
| 3:15 | Sign in as a team lead, **Reopen**; as the officer, approve ₹24,000 | History shows "Amendment 1" with a new RequestId and "Amends core ref N" |
| 3:45 | **Audit** (`/audit`) | Chain check status at the top; every event in order; CSV export |
| 4:15 | **Metrics** (`/metrics`) | Turnaround, within-15-days share, override rate, ₹ per claim; click a tile to see the exact claims |
| 4:40 | **Ask** tab on CLM013: "Why is the payable ₹24,000?" | Answer cites `[p…]` and `[§4.3]`, `[§6.1]`; a question with no source gets "No source found" |

Optional: `bun scripts/verify-audit-chain.ts` in a terminal prints the chain head.

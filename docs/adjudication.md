# Adjudication engine and fraud checks

No LLM touches money. Every rupee is computed by pure TypeScript from `ClaimFacts`, a versioned ruleset and the fraud signals. Each line gets a payable amount, a reason and clause ids. Each claim-level adjustment is a step with its delta and running total. Every cited clause carries its exact text from `data/policies/*.txt`.

## Files

| File | Role |
|---|---|
| `src/lib/adjudication/policies.ts` | Rulesets (SMART, FAMILY, SENIOR) as data: clause text, room limits, conditions, non-payables, exclusions, waiting periods, sub-limits, co-pays, claim types, decision threshold. `RULESET_VERSION`. |
| `src/lib/adjudication/engine.ts` | `adjudicateFacts(facts, fraud, ruleset, options)`: pure, synchronous. `ENGINE_VERSION`. |
| `src/lib/adjudication/index.ts` | `adjudicate(facts, fraud)`: picks the ruleset from `facts.member.plan`, asks the clause-reasoning seam about ambiguous lines, calls the engine. |
| `src/lib/adjudication/clause-reasoning.ts` | Seam for future LLM clause interpretation (`interpretClause`, which returns `null` today) and `verifyInterpretation`, which checks that a returned citation is verbatim clause text. |
| `src/lib/fraud/checks.ts` | Pure fraud checks over `ClaimFacts`. |
| `src/lib/fraud/index.ts` | `detectFraud(facts)`: pure checks plus a database lookup for cross-claim duplicate bills. |
| `src/lib/claim-utils.ts` | Shared helpers: calendar dates, half-up rounding in paise, text normalisation, duplicate bill-page detection. |
| `src/lib/adjudication/fixtures.ts` | Test-only: converts `data/gold/annotations/CLMxxx.json` into `ClaimFacts`, plus a synthetic-claim builder. |

Tests: `bun test src/lib/adjudication src/lib/fraud`. The gold test asserts, for all 20 claims, the exact payable, billed amount, decision, that gold clause ids are cited, and the fraud signals.

## Order of rules

1. **Billed amount.** Billed is the sum of the line items, never the printed total (CLM008: printed 97,250, billed 57,250). A bill page whose line content matches an earlier page (and whose bill number matches, when both have one) is the same bill submitted twice. Its lines get billed 0, payable 0, and a reason naming the original line, so the bill counts once (CLM007, CLM019).
2. **Guards that send the claim to `query` with payable 0.** These fire when there is no member record, no ruleset for the plan, a claim type the ruleset does not configure, or no line items.
3. **Non-payables (5.1), removed first at 100%.** A deterministic keyword matcher over the line description decides: admission kit, toiletries, attendant, documentation, gloves, diet for attendant, telephone, cosmetic. It overrides the extraction category in both directions. A line called "Gloves" but categorised `consumable` is still non-payable. A line the extraction model marked `non_payable` that matches no listed item is still removed, but it is recorded as `decidedBy: "extraction_category"` with a reason asking the officer to confirm. A verified clause-reasoning answer can decide `other` and unlisted `non_payable` lines (`decidedBy: "clause_reasoning"`). Every line records `decidedBy`.
4. **Room rent cap (4.1).** The per-day rate (line rate, else amount ÷ quantity, else the bill's room rate) is compared with the plan limit: Smart 1% / 2% of sum insured (normal / ICU), Family 6,000 / 12,000, Senior 5,000 / 10,000. A rate above the limit is paid at limit × days. A rate equal to the limit is not capped (CLM001, 006, 011, 012, 020). ICU is detected from the line category, the description, or the bill's room type.
5. **Proportionate deduction (4.2).** Nursing, doctor, surgeon, anaesthetist and OT lines are paid at limit ÷ charged rate. Pharmacy, implants, consumables, diagnostics and other lines are not reduced (CLM003, 005, 008, 010, 015, 016, 019). When there are several room lines, the ratio is total room payable ÷ total room charged.
6. **Rounding.** Each pro-rated line is rounded half-up to the rupee, and the lines are then summed. This uses exact BigInt arithmetic, never floats. CLM010 and CLM015 rule out rounding only the total, CLM008 rules out floor, and CLM005 and CLM019 rule out ceiling.
7. **Exclusions (5.2) and waiting periods (3.1, 3.2).** When any applies, every line becomes 0 and the decision is `reject`.
   - 3.1: the claim is covered from first policy start + 30 days. Accidents are exempt. An accident is detected from keywords (accident, RTA, MLC, injury, trauma and similar) or an ICD-10 S/T code.
   - 3.2: cataract, inguinal hernia, knee replacement, hysterectomy and kidney stones are covered from start + 24 months. The anniversary day itself is covered (CLM016: start 2024-10-16, admission 2026-10-16, paid). A start on 29 Feb clamps to 28 Feb.
   - Condition matching is deterministic keyword matching over the diagnosis, the procedure and the discharge-summary notes (cataract, phaco, IOL, H25/H26; inguinal, hernioplasty; TKR, TKA; hysterectomy, TAH, LAVH; renal calculus, PCNL, URS, RIRS, ESWL, N20 and others). Umbilical, incisional, hiatus and femoral hernias are not 3.2.
8. **Sub-limits (4.3), after all line deductions.** The cataract cap is per eye: Smart 40,000, Family 35,000, Senior 30,000, and twice that when the text says bilateral or both eyes. Proven by CLM012, 013, 016, 018 and 020. CLM016 applies 4.2 first and then the cap.
9. **Co-pay (6.1), last.** Smart takes 10% when the patient is aged 61 or more at admission. Senior takes 20% always (CLM009, 013, 014, 018). Family has none. The co-pay is rounded half-up to the rupee. CLM013 and CLM018 show it applies after the sub-limit: min(admissible, 30,000) × 0.8 = 24,000.

## Decision

| Decision | Rule |
|---|---|
| `query` | Any high-severity fraud signal (7.4), a guard from step 2, a missing admission date, or a clause-reasoning answer whose citation fails verification. The payable is still computed (CLM008, CLM016). |
| `reject` | Payable is 0, for example from a waiting period or an exclusion. |
| `approve` | Payable equals billed, or the only reduction is non-payables at or below `decision.approveMaxNonPayableRatio` of billed. |
| `partial` | Anything else: 4.1/4.2, 4.3 or 6.1 reduced the amount, or the non-payables are above the threshold. |

**Approve/partial threshold: 5%** (`approveMaxNonPayableRatio: 0.05`, inclusive). Gold only bounds it. Approve is seen at up to 1.54% (CLM017, 2,050 of 133,450), and partial is seen at 9.12% (CLM002, 3,000 of 32,900). An absolute cut between 2,050 and 3,000 would fit the gold set equally well. 5% of billed is the simplest rule consistent with all 20 claims. It is one ruleset number, so claims 21 to 60 can move it.

Reasons follow the gold wording. They start with the fraud messages ("Bill total does not match its line items (clause 7.4)"), then the sub-limit and co-pay reasons ("Cataract sub-limit INR 40,000 (clause 4.3)", "Co-pay 20% (clause 6.1)"). When neither applies, the reason is "Payable as per policy".

## Age at admission

Age is completed years from `DateOfBirth` to the admission date, which is the literal reading of "aged 61 or above at admission". Gold does not constrain this choice. No Smart claim in CLM001 to CLM020 is near 61; the oldest is CLM016 at 59. CLM002 shows that documents and the core `Age` field use the calendar-year difference (41 printed, 40 completed). The core `Age` is used only when the date of birth is missing. **This is a guess**: if hidden claims show gold uses the calendar-year age, change `ageAtAdmission` in `engine.ts`.

## Fraud checks (`src/lib/fraud/checks.ts`)

Severity `high` means a 7.4 document problem, and the claim goes to `query`. Severity `low` is shown to the officer and never changes the decision. In gold, only CLM008 and CLM016 are queries.

| Check | Type, severity | Rule |
|---|---|---|
| Total mismatch | `total_mismatch`, high | A bill's printed total differs from the sum of its lines by more than ₹1. Checked per bill, with duplicate pages removed (CLM008). |
| Discharge before admission | `impossible_dates`, high | On any document (CLM016). |
| Date in the future | `impossible_dates`, high | Admission or discharge after today. |
| Bill before admission | `impossible_dates`, high | Bill date earlier than the admission date. |
| Stay/room days | `impossible_dates`, high | Room-rent quantity ≠ discharge − admission (a 0-night stay may bill 1 day). |
| Name, age, gender | `name_age_mismatch`, high | Tolerates case, honorifics (Mr, Mrs, Smt, Shri, Dr…), initials, word order, and age off by 1 from either the calendar-year or the completed age. |
| Same bill twice in a claim | `duplicate_bill`, low | Counted once and not queried (CLM007, CLM019). |
| Altered copy in a claim | `duplicate_bill`, high | Same bill number on two pages, with the same item at different amounts. |
| Cross-claim duplicate | `duplicate_bill`, high | Another claim has the same hospital and bill number, or the same hospital, total and admission/discharge dates. |

The cross-claim lookup (`findPriorBillsInDb`) finds candidate claims through `ExtractedField` rows named `billNumber` (case-insensitive) and through `Claim.totalBilledPaise`. It then reads their `hospital`, `billNumber`, `admissionDate` and `dischargeDate` fields. The schema is unchanged. `detectFraud(facts, { findPriorBills, now })` accepts a stub for tests.

## Clause reasoning seam

`index.ts` sends a line to `interpretClause` only when the rules cannot place it: category `other`, or `non_payable` with no keyword match. Today the seam returns `null`, and the engine works without it. When it is enabled, each answer must carry a clause id and a quotation. `verifyInterpretation` accepts the answer only if the clause exists in that plan's ruleset and the quotation is a verbatim substring of its text after whitespace normalisation. Otherwise the claim goes to `query` with the reason, and the line falls back to the deterministic rule. A verified diagnosis interpretation (`options.diagnosisInterpretation`) can switch on an existing exclusion, waiting period or sub-limit clause. It cannot invent amounts.

## Adding a claim type or a co-pay rule (change request)

Both are data edits in `policies.ts`; the engine does not change.

- **New claim type:** add a `ClaimTypeDef` to `claimTypes`, with `id`, `aliases` matching the incoming `facts.claimType`, its coverage `clause` and its text in `clauses`, and `roomRent: true|false`. Rules specific to the type are scoped with `{ field: "claimType", op: "eq", value: "<id>" }`. That covers a sub-limit (add a `SubLimitRule` with `per: "claim"`), a waiting period, or an exclusion. A claim type the ruleset does not list goes to `query`. It is never priced under the wrong rules.
- **New co-pay rule:** add a `CopayRule` `{ id, clause, label, percent, when }` to the plan's `copays`, and add its clause text. `when` is a predicate over `ageAtAdmission`, `memberAge`, `claimType`, `network`, `plan`, `sumInsuredPaise`, `stayDays`, `billedPaise` or `{ condition }`, combined with `all`, `any` and `not`. When more than one co-pay applies, `copayStacking` decides how they combine: `"sequential"` (each on the running amount, the default) or `"additive"` (all on the same base).
- Bump `RULESET_VERSION`. Then add a gold-style test, following the example "a new claim type and a new co-pay rule need only ruleset data" in `engine.test.ts`.

If the new rule needs a fact the predicate fields do not expose (say, the hospital's city), add one case to `fieldValue` in `engine.ts`. That is the only engine edit a change of this shape can need.

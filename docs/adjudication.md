# Adjudication engine and fraud checks

No LLM touches money. Every rupee is computed by pure TypeScript from `ClaimFacts`, a versioned ruleset and the fraud signals. Each line gets a payable amount, a reason and clause ids. Each claim-level adjustment is a step with its delta and running total. Every cited clause carries its exact text from `data/policies/*.txt`.

## Files

| File | Role |
|---|---|
| `src/lib/adjudication/policies.ts` | Rulesets (SMART, FAMILY, SENIOR) as data: clause text, room limits, conditions, non-payables, exclusions, waiting periods, sub-limits, co-pays, claim types, decision threshold, rule profile. `RULESET_VERSION`. |
| `src/lib/adjudication/engine.ts` | `adjudicateFacts(facts, fraud, ruleset, options)`: pure, synchronous. `ENGINE_VERSION`. |
| `src/lib/adjudication/index.ts` | `adjudicate(facts, fraud)`: picks the ruleset from `facts.member.plan`, asks the clause-reasoning seam about ambiguous lines, calls the engine. |
| `src/lib/adjudication/clause-reasoning.ts` | Seam for future LLM clause interpretation (`interpretClause`, which returns `null` today) and `verifyInterpretation`, which checks that a returned citation is verbatim clause text. |
| `src/lib/fraud/checks.ts` | Pure fraud checks over `ClaimFacts`. |
| `src/lib/fraud/index.ts` | `detectFraud(facts)`: pure checks plus a database lookup for cross-claim duplicate bills. |
| `src/lib/claim-utils.ts` | Shared helpers: calendar dates, half-up rounding in paise, text normalisation, duplicate bill-page detection. |
| `src/lib/adjudication/fixtures.ts` | Test-only: converts `data/gold/annotations/CLMxxx.json` into `ClaimFacts`, plus a synthetic-claim builder. |

Tests: `bun test src/lib/adjudication src/lib/fraud`. The gold test asserts, for all 20 claims, the exact payable, billed amount, decision, that gold clause ids are cited, and the fraud signals. `profiles.test.ts` covers each rule profile flag and the query categories.

## Order of rules

1. **Billed amount.** Billed is the sum of the line items, never the printed total (CLM008: printed 97,250, billed 57,250). A bill page whose line content matches an earlier page (and whose bill number matches, when both have one) is the same bill submitted twice. Its lines get billed 0, payable 0, and a reason naming the original line, so the bill counts once (CLM007, CLM019).
2. **Guards that send the claim to `query` with payable 0.** These fire when there is no member record, no ruleset for the plan, a claim type the ruleset does not configure, or no line items.
3. **Non-payables (5.1), removed first at 100%.** A deterministic keyword matcher over the line description decides: admission kit, toiletries, attendant, documentation, gloves, diet for attendant, telephone, cosmetic. It overrides the extraction category in both directions. A line called "Gloves" but categorised `consumable` is still non-payable. A line the extraction model marked `non_payable` that matches no listed item is still removed, but it is recorded as `decidedBy: "extraction_category"` with a reason asking the officer to confirm. The `irdai-strict` profile pays such a line instead (see [Rule profiles](#rule-profiles)). A verified clause-reasoning answer can decide `other` and unlisted `non_payable` lines (`decidedBy: "clause_reasoning"`). Every line records `decidedBy`.
4. **Room rent cap (4.1).** The per-day rate (line rate, else amount ÷ quantity, else the bill's room rate) is compared with the plan limit: Smart 1% / 2% of sum insured (normal / ICU), Family 6,000 / 12,000, Senior 5,000 / 10,000. A rate above the limit is paid at limit × days. A rate equal to the limit is not capped (CLM001, 006, 011, 012, 020). ICU is detected from the line category, the description, or the bill's room type.
5. **Proportionate deduction (4.2).** Nursing, doctor, surgeon, anaesthetist and OT lines are paid at limit ÷ charged rate. Pharmacy, implants, consumables, diagnostics and other lines are not reduced (CLM003, 005, 008, 010, 015, 016, 019). When there are several room lines, the ratio is total room payable ÷ total room charged.
6. **Rounding.** Each pro-rated line is rounded half-up to the rupee, and the lines are then summed. This uses exact BigInt arithmetic, never floats. CLM010 and CLM015 rule out rounding only the total, CLM008 rules out floor, and CLM005 and CLM019 rule out ceiling.
7. **Exclusions (5.2) and waiting periods (3.1, 3.2).** When any applies, every line becomes 0 and the decision is `reject`.
   - 3.1: the claim is covered from first policy start + 30 days. Accidents are exempt. An accident is detected from keywords (accident, RTA, MLC, injury, trauma and similar) or an ICD-10 S/T code. It can come from the diagnosis, the procedure, or the discharge summary's `accident_history` field. That field counts only when the extraction marks it `stated` and returns the printed sentence. When the exemption is what makes an early admission payable, the claim is decided by the normal rules. The engine adds a low-severity `exemption_applied` notice, "Accident exemption applied (clause 3.1)", which carries the evidence page and text. The notice is shown to the officer. It never routes the claim to `query` and is never a fraud flag. Text from a page flagged with `contains_instructions` never waives a waiting period.
   - 3.2: cataract, inguinal hernia, knee replacement, hysterectomy and kidney stones are covered from start + 24 months. The anniversary day itself is covered (CLM016: start 2024-10-16, admission 2026-10-16, paid). A start on 29 Feb clamps to 28 Feb.
   - Condition matching is deterministic keyword matching over the structured diagnosis and procedure fields (cataract, phaco, IOL, H25/H26; inguinal, hernioplasty; TKR, TKA; hysterectomy, TAH, LAVH; renal calculus, PCNL, URS, RIRS, ESWL, N20 and others). Umbilical, incisional, hiatus and femoral hernias are not 3.2. Model `notes` are free text for the officer, and they never feed condition matching, exclusions or the bilateral cataract cap. A match is ignored when the same clause negates it. For example, "No history of trauma or injury", "fracture ruled out" and "denies any accident" do not count.
8. **Sub-limits (4.3), after all line deductions.** The cataract cap is per eye: Smart 40,000, Family 35,000, Senior 30,000, and twice that when the text says bilateral or both eyes. Proven by CLM012, 013, 016, 018 and 020. CLM016 applies 4.2 first and then the cap.
9. **Co-pay (6.1).** Smart takes 10% when the patient is aged 61 or more at admission. Senior takes 20% always (CLM009, 013, 014, 018). Family has none. The co-pay is rounded half-up to the rupee. CLM013 and CLM018 show it applies after the sub-limit: min(admissible, 30,000) × 0.8 = 24,000.
10. **Sum insured (1.3), last.** The payable is capped at `member.availableSumInsuredPaise` (the balance left this policy year) when the caller supplies it, else at the sum insured. A sum insured of 0 or missing from the core sends the claim to query (`system`, "Sum insured not available from the core system"). No limit is computed from 0: the 1.3 cap is skipped, Smart's percentage room limits are not applied (the room line says so), fixed limits still apply, and the payable stays as a suggestion. A capped claim is `partial`, with the step "Capped at the sum insured INR … (clause 1.3)". Every gold payable is below its sum insured, and `gold.test.ts` asserts it. GetPolicy returns no balance today, so `availableSumInsuredPaise` is always unknown until the core adapter fills it.

## Decision

| Decision | Rule |
|---|---|
| `query` | Any of: a high-severity fraud signal (7.4), including the extraction trust signals below; a guard from step 2; a missing admission date; under `irdai-strict`, an unknown sum insured balance; a clause-reasoning answer whose citation fails verification, whose confidence is below 0.7, or that says "payable" for a line the rules hold as non-payable. The payable is still computed (CLM008, CLM016). |
| `reject` | Payable is 0, for example from a waiting period or an exclusion. |
| `approve` | Payable equals billed, or the only reduction is non-payables at or below `decision.approveMaxNonPayableRatio` of billed. |
| `partial` | Anything else: 4.1/4.2, 4.3 or 6.1 reduced the amount, or the non-payables are above the threshold. |

**Approve/partial threshold: 5%** (`approveMaxNonPayableRatio: 0.05`, inclusive). Gold only bounds it. Approve is seen at up to 1.54% (CLM017, 2,050 of 133,450), and partial is seen at 9.12% (CLM002, 3,000 of 32,900). An absolute cut between 2,050 and 3,000 would fit the gold set equally well. 5% of billed is the simplest rule consistent with all 20 claims. It is one ruleset number, so claims 21 to 60 can move it.

Reasons follow the gold wording. They start with the fraud messages ("Bill total does not match its line items (clause 7.4)"), then the sub-limit and co-pay reasons ("Cataract sub-limit INR 40,000 (clause 4.3)", "Co-pay 20% (clause 6.1)"). When neither applies, the reason is "Payable as per policy".

### Query reason categories

`result.queryReasons` lists why a claim is on query, each with a category. It is empty when the decision is not `query`. The `decision` and `reasons` values are unchanged; `reasons` still starts with the same messages. Only `document_deficiency` reasons may produce an external deficiency letter (legal review F8).

| Category | Reasons |
|---|---|
| `internal_review` | Every high-severity signal (fraud checks and extraction trust signals, including unreadable pages); a clause-reasoning answer that fails verification, is below 0.7 confidence, or says "payable" for a held line; a missing first policy start date; an unknown sum insured balance under `irdai-strict`. |
| `document_deficiency` | No admission date; no bill line items. |
| `system` | The core could not return the policy, or the member record is missing; the sum insured is missing or 0; no ruleset for the plan; a claim type the ruleset does not configure. |

Results stored before engine 1.2.0 have no `queryReasons`.

## Rule profiles

A `RuleProfile` in `policies.ts` holds the settings where the gold set's conventions and a strict reading of IRDAI rules differ (`docs/reviews/legal.md` F4 and F6). `rulesetForPlan(plan, profile)` and `adjudicate(facts, fraud, profile)` take one; both default to `GOLD_PROFILE`. A non-default profile is appended to the ruleset version, for example `SMART@2026-12-23.2+irdai-strict`, so each stored adjudication records which settings produced it.

| Flag | `gold` (default) | `irdai-strict` | Why |
|---|---|---|---|
| `unlistedNonPayable` | `"remove"`: removed, officer to confirm | `"pay_and_check"`: paid in full, with a low-severity `possible_non_payable` notice; no query | PPMC Section 2 para 16.3: no deductions outside the listed exclusions (F4.1) |
| `nonPayables.itemExceptions` | `false`: every "gloves" line is non-payable | `true`: `NonPayableItem.payableWhen` applies, so sterile or surgical gloves are paid; plain, unsterile and non-sterile gloves are not | Standard non-medical items list I (F4.2) |
| `proportionate.applyOnIcu` | `true`: a capped ICU room pro-rates nursing, doctor, surgeon, anaesthetist and OT | `false`: the ICU room is still capped at its limit, but nothing else is reduced | IRDAI/HLT/REG/CIR/151/06/2020 (F4.3) |
| `sumInsured.cap` | `true` | `true` | Clause 1.3 (F6) |
| `sumInsured.unknownBalance` | `"assume_sum_insured"` | `"query"` (internal review) | F6. Because GetPolicy returns no balance, every `irdai-strict` claim queries until the core adapter supplies `availableSumInsuredPaise` |

On the 20 gold claims, `irdai-strict` changes no payable and no decision except through the unknown-balance query (`profiles.test.ts`). CLM001's "Gloves" line names no sterility, so it stays non-payable. The 2020 circular's second condition, no proportionate deduction at hospitals without room-category billing, is not modelled, because no extracted fact says how a hospital bills.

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

Extraction trust signals (`extractionTrustSignals` in `engine.ts`) are high severity. The engine always adds them, so each one routes the claim to `query`. Their types are not in the hook's `fraud_flags` list.

| Check | Type, severity | Rule |
|---|---|---|
| Unreadable page | `page_unreadable`, high | A page of the claim failed extraction, has no extraction, or its stored extraction does not match the schema (`ClaimFacts.unreadablePageIds`, set by `processClaim` and the eval runner). |
| Injected instructions | `prompt_injection`, high | A page has `contains_instructions` set: it holds text addressed to an automated reader. The quote goes into the evidence and never into `notes`. |
| Low-confidence bill | `low_confidence`, high | A bill page has an extraction confidence below 0.7 (`MIN_MODEL_CONFIDENCE`). |

The cross-claim lookup (`findPriorBillsInDb`) finds candidate claims through `ExtractedField` rows named `billNumber` (case-insensitive) and through `Claim.totalBilledPaise`. It then reads their `hospital`, `billNumber`, `admissionDate` and `dischargeDate` fields. The schema is unchanged. `detectFraud(facts, { findPriorBills, now })` accepts a stub for tests.

## Clause reasoning seam

`index.ts` sends a line to `interpretClause` only when the rules cannot place it: category `other`, or `non_payable` with no keyword match. Today the seam returns `null`, and the engine works without it. When it is enabled, each answer must carry a clause id and a quotation. `verifyInterpretation` accepts the answer only if the clause exists in that plan's ruleset and the quotation is a verbatim substring of its text after whitespace normalisation. Otherwise the claim goes to `query` with the reason, and the line falls back to the deterministic rule. A verdict can lower or hold a payable amount but never raise it. A verified `payable` verdict on an unlisted `non_payable` line keeps that line at 0 and sends the claim to `query` until an officer confirms. An answer with a confidence below 0.7 also goes to `query`. Line descriptions come from claimant documents. A real implementation must pass them to the model as delimited data in the user turn, never in the system prompt. A verified diagnosis interpretation (`options.diagnosisInterpretation`) can switch on an existing exclusion, waiting period or sub-limit clause. It cannot invent amounts.

## Adding a claim type or a co-pay rule (change request)

Both are data edits in `policies.ts`; the engine does not change.

- **New claim type:** add a `ClaimTypeDef` to `claimTypes`, with `id`, `aliases` matching the incoming `facts.claimType`, its coverage `clause` and its text in `clauses`, and `roomRent: true|false`. Rules specific to the type are scoped with `{ field: "claimType", op: "eq", value: "<id>" }`. That covers a sub-limit (add a `SubLimitRule` with `per: "claim"`), a waiting period, or an exclusion. A claim type the ruleset does not list goes to `query`. It is never priced under the wrong rules.
- **New co-pay rule:** add a `CopayRule` `{ id, clause, label, percent, when }` to the plan's `copays`, and add its clause text. `when` is a predicate over `ageAtAdmission`, `memberAge`, `claimType`, `network`, `plan`, `sumInsuredPaise`, `stayDays`, `billedPaise` or `{ condition }`, combined with `all`, `any` and `not`. When more than one co-pay applies, `copayStacking` decides how they combine: `"sequential"` (each on the running amount, the default) or `"additive"` (all on the same base).
- Bump `RULESET_VERSION`. Then add a gold-style test, following the example "a new claim type and a new co-pay rule need only ruleset data" in `engine.test.ts`.

If the new rule needs a fact the predicate fields do not expose (say, the hospital's city), add one case to `fieldValue` in `engine.ts`. That is the only engine edit a change of this shape can need.

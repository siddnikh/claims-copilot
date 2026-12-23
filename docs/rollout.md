# Discovery and rollout plan

How the copilot goes from the hackathon build to daily use by Starr Health claims officers. Facts from the brief: 40,000 claims a month, 10 to 40 pages per claim, a 4-day turnaround the regulator wants shorter, a legacy SOAP core, data that must stay in India, and scope that changes mid-engagement. Every other number below is either a baseline to measure or a proposed target, and is labelled as such.

## 1. Discovery questions

### Claims operations (head of claims, team leads, 2 to 3 officers)

1. What does "turnaround" start and stop on today: document receipt, last document, decision, or payment? Which stage takes most of the 4 days? The regulator's clock runs from submission of the claim to payment, 15 days for reimbursement, with interest from intimation (see section 4), so we need intimation, submission and payment dates per claim.
2. How many minutes does an officer spend per claim, by claim type, and how much of that is reading versus waiting for documents?
3. What is the claim mix by plan (Smart, Family, Senior), cashless versus reimbursement, network versus non-network, and inpatient versus day care?
4. How do officers decide approve versus partial when only small non-payables are deducted? Our gold data implies a threshold between 1.5% and 9.1% of billed; we use 5% as a working rule. What is the written rule?
5. Which deductions are disputed most often, and by whom (hospital, member, TPA)?
6. What happens to a "query" claim today: who receives it, what is the SLA, how is it closed?
7. Are there unwritten conventions (rounding, day counting, which age to use for the 61 co-pay boundary) that differ between officers or branches?

### IT and core system team

1. Which core environment can we use for the pilot (sandbox, UAT, production read-only), and who approves writes to production?
2. Real limits of the SOAP service: concurrent sessions per service account, calls per session, rate limits, maintenance windows, typical SYSTEM_BUSY frequency.
3. Does SubmitClaimDecision guarantee idempotency on RequestId indefinitely, or for a window? Can a decision be amended after submission?
4. How do documents reach us in production: a document management system, email, a TPA portal, scanned batches? Push or pull?
5. Identity: SSO provider, officer roles, and whether officer ids in the core match ours.
6. Hosting constraints: is a Vercel deployment in Mumbai acceptable, or must it run in Starr's cloud account or data centre?

### Compliance and legal

1. Which data may leave India, if any, and under what contract (see `data-residency.md`)?
2. Retention periods for claim documents, extracted data, audit logs and model inputs and outputs.
3. Whether IRDAI expectations for outsourced or automated claim processing require notification, approval or specific disclosures for an AI-assisted decision.
4. Requirements for explaining a deduction to the member: does a clause reference plus a plain-language reason meet them?
5. Who signs off a ruleset change before it affects live claims?
6. The open questions in `compliance.md` section 6: Claims Review Committee approvals, portability credit, the non-payable annexure, proportionate deduction on ICU, and Significant Data Fiduciary status.

### SIU (special investigations, fraud)

1. Which fraud patterns cost Starr most today: duplicate billing across claims, inflated totals, altered dates, identity substitution, phantom admissions?
2. How many claims are referred to SIU per month, and how many are confirmed? This sets the base rate for precision and recall.
3. What evidence does SIU need in a referral, and in what format?
4. How long after a claim is a fraud confirmed? Recall can only be measured on confirmed cases, and that lag shapes the measurement window.
5. What false-alarm rate is SIU willing to absorb per week?

### Process items to discover

Real claims workflows include steps the hackathon scope leaves out. None blocks the hackathon; each needs a discovery answer before the pilot handles that kind of claim. Sources are in `compliance.md`.

1. **Cashless.** The 2024 health master circular (IRDAI/HLT/CIR/PRO/84/5/2024, 29 May 2024, para 15(a)) tells insurers to keep reimbursement "at bare minimum". Cashless runs on 1-hour authorisation and 3-hour discharge timelines (paras 15(b) and 16). Pre-authorisation and discharge approval are the natural next use case.
2. **Sum insured.** The sum insured still available, cumulative bonus, restoration, and claims already paid in the policy year. Does the core expose these, or a claims-history call?
3. **Pre- and post-hospitalisation expenses, and day-care procedures.** How they arrive and how they are linked to the inpatient claim.
4. **Package rates and network tariffs** (PPN or GIPSA) at network hospitals.
5. **Multiple policies.** Contribution when the member holds cover with another insurer (master circular para 18).
6. **Waiting periods and portability.** Whether the core's first policy start date already counts cover carried over through portability or migration (master circular paras 8, 11 and 12). If not, ported members will be rejected wrongly.
7. **Hospital eligibility.** Registration and the policy's "hospital" definition.
8. **Payment.** KYC and bank details, and who pays (Starr or a TPA).
9. **TPA involvement.** Which claims a TPA handles, and what it sends us.
10. **Accident cases.** When accident detection (MLC, RTA, ICD S and T codes) decides a waiting-period outcome, the claim goes to officer review, because medico-legal cases also involve police intimation.
11. **Starr conventions, not regulation.** Co-pay applied after sub-limits, and per-line rounding, follow the gold set. Confirm them with claims ops.

## 2. Assumptions until discovery answers them

1. Officers keep full decision authority; the copilot proposes. No claim is paid without an officer's action.
2. The policy wordings in `data/policies/` are the live wordings for the three plans.
3. The conventions inferred in `data/gold/FINDINGS_*.md` (order of operations, per-line half-up rounding, inclusive 24-month waiting, 5% approve threshold) match Starr's practice.
4. The core sandbox behaves like production for session expiry, latency and faults.
5. Pilot volume is small enough for one service account on the core.
6. Documents arrive digitally (scans or photos), not as paper to be scanned by us.

## 3. Pilot with 5 officers

Proposed length: 12 weeks after a 2-week setup. Each phase has an exit gate (section 7).

| Weeks | Phase | What officers do | What the copilot does |
|---|---|---|---|
| -2 to 0 | Setup | Two officers walk us through 20 real claims each | Deploy in-region, connect core sandbox, load rulesets, run gold evals, agree metric definitions |
| 1 to 4 | Shadow | Decide every claim exactly as today, in the core system | Processes the same claims in parallel; officers do not see its output during the decision. We compare afterwards. |
| 5 to 8 | Assisted | Work from the workbench: review the proposal, approve or override with a reason | Proposes decision, payable, line reasons and fraud signals; pushes the officer's decision to the core |
| 9 to 12 | Selective fast lane | Clean claims arrive pre-checked in a separate queue; the officer signs off in one action, or opens it to review | Routes a claim to the fast lane only if every condition below holds |

Fast-lane conditions (all must hold): the proposal is not a rejection (rejections always need Claims Review Committee approval), no fraud signal of any severity, every page classified with confidence above a threshold set from shadow data, no page failed, no clause interpretation call was needed, the claim type and plan are in the agreed scope, the payable is below an amount cap agreed with claims ops, and the ruleset version has passed the eval gate. Officers still sign off each claim; nothing is pushed to the core without that action. Every fast-lane officer also reviews a random sample of 10% of their fast-lane claims in full (proposed rate).

Shadow mode first, because it measures the copilot against officers without changing any outcome and gives the baselines every later target depends on.

### Claim mix and sampling

1. Shadow: all claims assigned to the 5 pilot officers, so the mix is the natural mix of their queue.
2. Stratify reporting by plan, claim type, document quality (printed, photo, handwritten, Hindi) and outcome (approve, partial, reject, query), so a good average cannot hide a bad stratum.
3. Oversample hard cases for the eval set: every override, every SIU referral, every handwritten or Hindi claim.
4. Hold out a fixed set of pilot claims, labelled by two officers independently, as the regression set for ruleset changes. Disagreements between the two officers are resolved by a team lead and recorded; they also measure the human agreement ceiling.

### Training

1. One 90-minute session before assisted mode: how to read a line reason, open a source page, read a clause citation, and override with a reason.
2. A one-page guide on when not to trust the copilot: low-confidence pages, handwritten pages, any fraud signal, any clause interpretation.
3. A weekly 30-minute review with the 5 officers: the week's overrides, false fraud alarms, and changes shipped in response.
4. Team leads get a separate session on the metrics page and the ruleset changelog.

### Feedback loop

1. Every override requires a reason, chosen from a short list (extraction wrong, rule wrong, rule missing, clause interpretation wrong, fraud signal wrong, other) plus free text.
2. Each week we triage overrides: extraction errors go to the extraction prompt and page tests; rule errors become a ruleset change; missing rules become discovery questions.
3. Each confirmed fix adds the claim to the eval set with the officer's final values as ground truth.
4. A fix ships only as a new ruleset or prompt version that passes the eval gate, with a changelog line that names the override that prompted it.

## 4. Success metrics

Baselines come from shadow mode unless the brief gives one. Targets are proposals to agree with Starr in week 0, not commitments.

| Metric | Definition | Baseline | Proposed target |
|---|---|---|---|
| Turnaround (regulatory) | Claim submission to payment, median and p90, plus the share of reimbursement claims paid within 15 days of submission. This is the regulator's clock: IRDAI Master Circular on Protection of Policyholders' Interests, IRDAI/PP&GR/CIR/MISC/117/9/2024, 5 Sep 2024, Part B para V.3(iii)(6). Interest at bank rate plus 2% runs from intimation (para V.2(ii)) | 4 days (brief); measure per stage in shadow | 100% within 15 days; median under 2 working days for pilot claims by week 12 |
| Turnaround (copilot stage) | Last document received to decision pushed to core, median and p90. Shows the copilot's own share of the clock | Measure in shadow | Median under 1 working day for pilot claims by week 12 |
| Officer minutes per claim | Time from opening a claim to decision, from workbench events | Measure in shadow by observation and time study | 50% lower in assisted mode for clean claims |
| Payable error vs officer final | Absolute difference between copilot payable and officer's final payable, in ₹ and as % of billed, mean and p95 | Measured in shadow | Exact match on 95% of non-query claims; p95 error under 1% of billed |
| Decision agreement | Share of claims where the copilot's decision equals the officer's final decision | Measured in shadow; compare with two-officer agreement on the held-out set | Within 5 points of human-human agreement |
| Fraud precision | Flags confirmed by SIU / all flags raised | SIU referral confirmation rate today | At or above SIU's current referral confirmation rate |
| Fraud recall | SIU-confirmed cases the copilot flagged / all SIU-confirmed cases in the window | Not measurable before; needs the SIU confirmation lag | 90% on the four graded patterns |
| Override rate | Claims where the officer changed decision or amount / claims decided | Measured from week 5 | Falling week on week; under 10% by week 12 |
| Cost per claim | Model cost (from `LlmCall`) plus infrastructure, in ₹ | Measured from week 1 | Agreed with claims ops against officer cost per claim |
| p95 latency per stage | Ingest, page read, adjudicate, core push, core reconcile | Measured from week 1 | Claim ready within 10 minutes of receipt at p95 |
| Availability | Share of business hours the workbench and pipeline accept and process claims | Measured from week 1 | 99.5% in business hours, excluding core outages |

Core outages are reported separately: a claim waiting on SYSTEM_BUSY counts against the core's availability, not ours, but it still counts in turnaround.

## 5. Go/no-go criteria

From shadow to assisted:

1. Payable exact match and decision agreement within 10 points of target on the shadow set, with no stratum below agreed minimums.
2. No case where the copilot proposed approve on a claim SIU later confirmed as fraud, or each such case explained and fixed.
3. Zero duplicate or lost core submissions in sandbox tests that inject SYSTEM_BUSY and SESSION_EXPIRED.
4. Compliance sign-off on the data residency position for the pilot deployment.
5. Before any real claim data: the Amazon Bedrock India profile (ap-south-1 and ap-south-2 only) is live as the inference path and has passed the eval gate on the gold and shadow sets. Until then, only synthetic claims are processed. Source: IRDAI Maintenance of Information Regulations 2025, Regulation 9(iii); see `data-residency.md`.
6. The core push refuses any claim without an officer action, and any rejection without a Claims Review Committee approval record (`compliance.md` section 1).

From assisted to fast lane:

1. Targets for payable error and decision agreement met for 2 consecutive weeks.
2. Override rate falling, and no override reason category that is unexplained.
3. Officers report (weekly review) that they check sources rather than accept proposals blindly; spot-checks in section 8 confirm it.
4. Head of claims signs the fast-lane conditions and amount cap.

Stop or roll back: any confirmed payment error above an agreed ₹ amount caused by the copilot, any data residency breach, or a week of decision agreement more than 10 points below the previous week.

## 6. Change management for policy changes

1. **Ruleset versioning.** Plan limits, sub-limits, co-pay rules, waiting periods, non-payable lists and thresholds live in a versioned ruleset. Each `Adjudication` row records `rulesetVersion` and `engineVersion`.
2. **Changelog.** Every version has an entry: what changed, which clause, effective date, who approved it, and the eval result.
3. **Eval gate.** A new version must reproduce every gold and held-out claim it is not meant to change, and the changed claims must match their new expected values. Results are attached to the changelog entry.
4. **Effective dates.** A claim is adjudicated under the ruleset in force for its admission date, so a mid-month wording change does not re-price earlier admissions.
5. **Replay.** Before release, the new version is run over recent claims in shadow and the differences are reviewed by a team lead.
6. **Same path for mid-week scope changes.** A new claim type or a new co-pay rule (the brief's change request) is a ruleset change plus test claims, shipped through the same gate.

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Extraction errors on handwriting and Hindi | Page-level confidence and handwritten and language flags; low-confidence or handwritten pages never enter the fast lane; line items checked against the printed total; Hindi and handwritten claims oversampled in evals |
| Model drift (provider updates the model) | Pin the model version; run the eval set on every model change before switching; track per-stratum accuracy weekly |
| Policy wording changes | Versioned rulesets with effective dates, changelog and eval gate (section 6) |
| Core outages and SYSTEM_BUSY | Decisions queue in Postgres with backoff; RequestId makes retries safe; reconcile confirms; the workbench shows "decided, waiting for core" so officers do not re-enter decisions |
| Core session limits (5 minutes, 25 calls, random early expiry) | Adapter counts calls, re-logs in before the limit and on SESSION_EXPIRED, retries the call once; one session shared per worker |
| Prompt injection via documents (text on a page telling the model to approve) | The model only extracts into a fixed schema and never decides; amounts are checked against line sums; clause answers need a verbatim quote that is validated against the wording; no tool access from the extraction call |
| PII leakage | No claim data in queue messages or logs; residency controls in `data-residency.md`; access by role; audit of every view and action |
| Officer over-reliance (automation bias) | Fast lane only for claims meeting strict conditions; 10% random full review; seeded test claims with known errors in assisted mode to check officers catch them; override rates tracked per officer |
| Regulator scrutiny | Every decision traceable to page, line, clause and ruleset version; officer remains the decision-maker; compliance reviews the explanation format before assisted mode |
| Mid-week scope changes | Rules as data plus eval gate; a change request is handled as a new ruleset version with test claims, not as a code rewrite |

## 8. Checking that officers still check

Over-reliance is the risk most likely to appear exactly when the pilot looks successful. In assisted mode we insert a small number of known-faulty test claims (proposed: 2 per officer per week) with a planted error in extraction or a rule. The share caught is reported in the weekly review. A falling catch rate blocks the move to the fast lane.

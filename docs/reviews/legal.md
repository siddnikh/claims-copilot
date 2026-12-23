# Legal, regulatory and claims-process review: claims-copilot

Reviewer: legal, regulatory and business-process review. Date: 23 Dec 2026. Repo: siddnikh/claims-copilot (read-only review, no files changed).

**DRAFT. NOT LEGAL ADVICE.** This review is an engineering reading of public Indian regulation for a hackathon entry. Every legal point needs confirmation by Starr Health's compliance and legal teams before real claims are processed. Confidence is marked on each source: **[Primary]** means the regulator's own text was read, **[Secondary]** means a law firm, vendor or news summary, and **[Unverified]** means it could not be confirmed this session.

---

## 1. Summary

1. **The product cannot lawfully process real claims on its current inference path.** Under the IRDAI regulations of January 2025 on maintenance of information, every claim record, electronic copies included, must be held "in data centres located and maintained in India only". Page images go to Anthropic's own API, which offers only `global` or `us` processing. A compliant Claude path does exist: Amazon Bedrock's India-only cross-region profile (Mumbai and Hyderabad). That path does not offer `claude-opus-5-5`, so moving to it means switching to Claude Opus 5 or Sonnet 5.6 and re-running the evals.
2. **A machine rejection can reach the core system without a human.** `src/lib/core/push.ts` falls back to the copilot's own `claim.decision` when no officer decision exists. IRDAI says no health claim may be repudiated without approval of the Claims Review Committee (CRC), and insurers may not outsource claims decision-making. The docs promise officer sign-off on every claim, but no code enforces it. This is the highest code-level risk.
3. **Partial settlements, and "approve" with small deductions, need a written reason citing the clause.** The engine already produces line reasons with clause ids, which is a real strength. What is missing is a member-facing letter, plus Ombudsman and grievance details. The 5% "approve" band also hides deductions that are legally a partial disallowance.
4. **Some deductions risk breaching IRDAI's "no further deductions" rule.** The engine removes lines the model labelled `non_payable` even when they match no listed item. It removes all gloves, while the standard IRDAI list pays sterilised gloves. It applies proportionate deduction when the ICU room is above its cap.
5. **Fraud language needs care.** The checks are good signals, but they are labelled "fraud" and cite clause 7.4 ("Fraud and misrepresentation"). Unproven fraud allegations lose in consumer commissions. Internally these should read as "signals needing review", and they should never appear in member letters.
6. **Process gaps a claims head would spot:**
   1. No check that the payable fits within the sum insured that is still available.
   2. No cashless flow.
   3. No statutory clock: reimbursement must be settled in 15 days from submission, and interest runs from intimation.
   4. Waiting periods do not account for portability credit.
   5. The policy wordings themselves state 30 days for payment, which conflicts with the current 15-day rule.
7. **DPDP Act:** most duties start around 13 May 2027 (18 months after the Rules were notified on 13 Nov 2025). The SPDI Rules 2011 apply until then. Retention must be at least 10 years under IRDAI, which conflicts with the current cascading delete of audit rows.

---

## 2. Findings ranked by risk

Severity: **Critical** = blocks real-data pilot or breaches a mandatory rule; **High** = likely regulatory or consumer-forum exposure; **Medium** = process gap or weak practice; **Low** = wording or documentation.

### F1. Critical: claim data leaves India through the LLM call

- **Where:** `src/lib/llm.ts` (Anthropic SDK, model `claude-opus-5-5`); `ctx/stack.md`; `docs/data-residency.md` section 2 states the gap honestly.
- **Rule:** IRDAI (Maintenance of Information by the Regulated Entities and Sharing of Information by the Authority) Regulations, 2025, F. No. IRDAI/Reg/4/211/2025, notified 1 Jan 2025, Gazette 3 Jan 2025. Regulation 9(iii): "Such records including those held in electronic mode, pertaining to all the policies issued and all claims made in India shall be held in data centres located and maintained in India only." Regulation 18 repeals the 2015 Records Regulations. [Primary, via the irdai.gov.in PDF linked at https://search.praeco.net/irdai/doc-a9c1ecf6935c]
- **Supporting signal:** IRDAI circular IRDAI/SUP/CIR/MISC/84/7/2025 (22 Jul 2025) told foreign reinsurer branches that records "including those maintained in electronic form" stay in India. [Secondary, https://www.thehindubusinessline.com/news/keep-data-collected-within-india-irdai-tells-foreign-reinsurers/article69846304.ece]
- **DPDP interplay:** DPDP Act 2023 s.16(2) preserves any sectoral law with stricter transfer restrictions, so the IRDAI rule governs. DPDP Rules 2025, Rule 15 (G.S.R. 846(E), 13 Nov 2025) adds no blacklist yet. Rule 13(4) can bar data from leaving India for Significant Data Fiduciaries. [Primary, https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf]
- **Anthropic API facts:** `inference_geo` accepts `"global"` or `"us"` only; workspace storage is US only (https://platform.claude.com/docs/en/manage-claude/data-residency, read 23 Dec 2026). Inputs and outputs are deleted within 30 days by default. Flagged content can be kept up to 2 years, even under zero data retention (https://platform.claude.com/docs/en/manage-claude/api-and-data-retention; https://privacy.claude.com/en/articles/7996866, updated 1 Jul 2026). [Primary]
- **Options, verified on 23 Dec 2026:**

  | Option | India-only? | Our model available? | Notes |
  |---|---|---|---|
  | Amazon Bedrock, India geo profile (`in.` model ids), launched 29 Sep 2026 | Yes: "route only between ap-south-1 and ap-south-2"; logs stay in the calling region | **No** for Opus 5.5. **Yes** for Claude Opus 5 (`in.anthropic.claude-opus-5`), Sonnet 5.6 (`in.anthropic.claude-sonnet-5-6`), Sonnet 5, Haiku 5.5, Haiku 4.5 | Recommended path. Bedrock is then the processor. Bedrock does not store prompts by default for these models. Source: https://aws.amazon.com/blogs/machine-learning/amazon-bedrock-expands-claude-model-availability-to-india-cross-region-inference/ ; https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html ; https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html [Primary] |
  | Bedrock global profile from Mumbai | No, routes to any AWS commercial region | Yes | Not compliant. |
  | Google Vertex AI | No Claude in asia-south1 or asia-south2; nearest is Tokyo | n/a | https://docs.cloud.google.com/gemini/platform/resources/locations [Primary] |
  | Microsoft Foundry | No India region (Global Standard or US Data Zone) | n/a | https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-from-partners [Primary] |
  | Anthropic API direct | No | Yes | Current setup. Acceptable only for synthetic data (the hackathon pack) or with Starr's written risk acceptance on de-identified data. |
  | In-India alternatives | Yes | Different model | Sarvam Vision 2.1 (https://www.sarvam.ai/blogs/sarvam-vision-2-1), BharatGen Patram 1.5 open-weight 7B (https://bharatgen.com/models/vision/), or open-weight vision models on Mumbai GPUs. Vendor claims, untested. [Secondary] |
  | PII redaction before any non-India call | Lowers exposure only | Yes | Does not cure Reg 9(iii): bills with diagnosis are still claim records. |

- **Unresolved:** for Opus 5 and Sonnet 5, the Bedrock region table and the Opus 5 model card disagree about in-region (single-region Mumbai) availability on the `bedrock-mantle` endpoint. Get AWS to confirm in writing.
- **Also check:** IRDAI Information and Cyber Security Guidelines 2026 (IRDAI/GA&HR/CIR/MISC/51/4/2026, 6 Apr 2026, replacing the 24 Apr 2023 guidelines), Annexure A controls 149 to 151. These ask whether the cloud service provider is MeitY-empanelled with a valid STQC audit, require an NDA, and require deletion at contract end (https://irdai.gov.in/documents/37343/366029/Annexure+A.pdf/f63588d8-671e-0058-77de-5ca362b94971) [Primary]. Vercel's runtime logs and control plane may sit outside India even with region `bom1` [Unverified]. CERT-In Directions of 28 Apr 2022 require ICT logs to be kept for 180 days within Indian jurisdiction (https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf) [Unverified, from memory].
- **Fix:** add a `LlmClient` implementation using `@anthropic-ai/bedrock-sdk` with an `in.` model id, selected by environment variable. Re-run gold and pilot evals on the new model before switching. Update `docs/data-residency.md` section 3 with the table above. The current text there is generic ("some cloud providers offer Claude models in regions in India").

### F2. Critical: automated rejection reaches the core without officer or CRC approval

- **Where:** `src/lib/core/push.ts` `finalDecision()`: `const decision = claim.officerDecision ?? claim.decision;`, and the same fallback for the payable. `core.push` is a job any code path can enqueue. The engine emits `reject` whenever payable is 0 (`engine.ts` line 462). That includes a claim whose every line is non-payable.
- **Rules:**
  1. Master Circular on Health Insurance Business, Ref. IRDAI/HLT/CIR/PRO/84/5/2024, 29 May 2024, para 17(a): "No claim shall be repudiated without the approval of PMC or a three-member sub-group of PMC called the Claims Review Committee (CRC)." Chapter II A.I(4)(b): the CRC "shall independently take final decision on repudiation of every claim." (https://irdai.gov.in/document-detail?documentId=4942918) [Primary, text checked]
  2. Master Circular on Protection of Policyholders' Interests, Ref. IRDAI/PP&GR/CIR/MISC/117/9/2024, 5 Sep 2024, Part B para V.3(iii)(4): same rule. (https://irdai.gov.in/document-detail?documentId=5625747) [Primary, text checked]
  3. Master Circular on Operations and Allied Matters of Insurers, IRDAI/PPGR/CIR/MISC/97/06/2024, 19 Jun 2024, para 21.1(iv)(b): insurers may not outsource "Decision making… in underwriting and claims functions". (https://avantiscdnprodstorage.blob.core.windows.net/legalupdatedocs/32783/Master_Circular_on_Operations_and_Allied_Matters_of_Insurers_June212024.pdf) [Primary]
- **Note on the reference number:** the task brief cited the health master circular as IRDAI/HLT/CIR/MISC/115/05/2024. The correct reference is IRDAI/HLT/CIR/PRO/84/5/2024. Use the correct one in docs and letters.
- **Fix:**
  1. `pushDecision` must refuse unless an `OfficerAction` exists for the claim's current adjudication.
  2. A `reject` additionally requires a CRC approval record: approver ids (three members), date and clause.
  3. Rename the engine's `reject` in officer-facing UI to "Proposed rejection: needs CRC approval". The eval hook value stays `reject`, because the grader fixes it.
  4. Log `crc.approved` and `crc.returned` audit events.

### F3. High: no reason letter to the claimant for rejections and partial settlements

- **Rule:** HMC para 17(b) and PPMC Part B para V.3(iii)(5): "In case, the claim is repudiated or rejected or disallowed partially, details shall be communicated to the claimant along with full details giving reference to the specific terms and conditions of the policy document." [Primary, text checked] No mandated letter format survives: the 2021 settlement-communication circular IRDAI/HLT/MISC/CIR/102/04/2021 was repealed (HMC Annexure-6, item 52).
- **Grievance details:** PPMC Part B para VI.2(i) says insurer grievances are resolved within 14 days, with reasons that refer to policy terms. Para VI.3(iii) says Ombudsman details go in the resolution letter, and HMC para 19 says every grievance response includes Ombudsman contact details. Neither strictly requires them in the repudiation letter itself, but good practice and the Citizens' Charter point that way. [Primary]
- **Gap:** core `remarks` are a semicolon-joined list cut at 1,000 characters (`push.ts`). That suits the core system, but no letter exists for the claimant. The 5% "approve" band means a claim with ₹2,050 deducted is reported as "approve", which is "disallowed partially" in law and still needs the letter.
- **Fix:** add a letter generator that uses the adjudication's line reasons and clause texts. Use the templates in section 3(d). Send a deduction statement for every claim where payable < billed, whatever the decision label.

### F4. High: deductions outside the listed exclusions

- **Rule:** PPMC Section 2, para 16.3: "No further deductions shall be made from the claim amount in the name of any other exclusions." [Primary, per research agent]
- **Three engine behaviours at risk:**
  1. **Unlisted `non_payable` lines are removed.** A line the extraction model marked `non_payable` with no keyword match is removed and marked "officer to confirm" (`engine.ts` around line 284; `docs/adjudication.md` step 3). That is a deduction based on a model label, not a listed exclusion. If officers accept it without checking, it breaches para 16.3. **Fix:** pay the line by default and raise a "check: possible non-payable" prompt for the officer.
  2. **Gloves are never paid.** The standard non-medical-items lists that insurers print show List I item "GLOVES (Sterilized Gloves Payable / Unsterilized Gloves not payable)", and List IV puts examination gloves into the cost of treatment (example filed list: https://www.godigit.com/content/dam/godigit/directportal/en/downloads/health/List%20of%20Non-Medical%20Items.pdf) [Secondary]. The Starr wordings say "gloves" without qualification, so the engine follows the wording. A real Starr wording would almost certainly attach the standard annexure, and then sterile surgical gloves must be paid. **Fix:** make the non-payable list a ruleset annexure with the item-level payable and not-payable distinctions.
  3. **ICU caps trigger proportionate deduction.** When the ICU room exceeds its cap, the engine applies the ratio to nursing, doctor and OT lines. The 2020 product-filing guidelines (IRDAI/HLT/REG/CIR/151/06/2020, 11 Jun 2020) barred proportionate deduction on ICU charges and at hospitals without room-category billing. That circular was repealed into the 2024 HMC (Annexure-6, item 19), and PPMC Schedule C para 3.1(ix) now only requires disclosure of proportionate deductions [Primary on the repeal; Uncertain on present force]. Most insurers still print the 2020 limits in their wordings, and a claims head will expect them. **Fix:** add ruleset flags `proportionate.applyOnIcu` (default false for a real deployment) and `proportionate.requiresDifferentialBilling`. Keep the current gold-matching behaviour behind the flag for the hackathon grader.

### F5. High: fraud labels and wording

- **Where:** `src/lib/fraud/checks.ts` messages ("… (clause 7.4)"), the `fraud_flags` field, and the `FraudSignal` table. Clause 7.4 of the wordings is titled "Fraud and misrepresentation".
- **Rules and risk:**
  1. IRDAI (Insurance Fraud Monitoring Framework) Guidelines, 2025, issued about 10 Oct 2025 and in force 1 Apr 2026, replace the 2013 framework. They require a board-approved anti-fraud policy with red-flag indicators, a Fraud Monitoring Committee and a Fraud Monitoring Unit, participation in the Insurance Information Bureau's caution repository, and an annual FMR-1 report. Reference number not confirmed. Sources: https://regstreetlaw.com/blog/irdais-new-fraud-monitoring-framework-2025/ (10 Oct 2025), https://www.thehindubusinessline.com/money-and-banking/irdai-directs-insurers-to-adopt-a-board-approved-anti-fraud-policy/article70147943.ece (10 Oct 2025), https://taxguru.in/wp-content/uploads/2025/10/IRDAI-Insurance-Fraud-Monitoring-Framework-Guidelines-2025.pdf (annexure) [Secondary]. The copilot's signals are red-flag indicators. They feed the Fraud Monitoring Unit and do not establish fraud.
  2. Moratorium: after 60 months of continuous cover, no policy or claim is contestable on non-disclosure or misrepresentation, "except on grounds of established fraud". Sources: Insurance Products Regulations 2024, Schedule III clause 8; HMC para 13; PPMC Part B para IV.8 [Primary for HMC and PPMC].
  3. Consumer forums put the burden of proving fraud on the insurer: NCDRC, *LIC v. Shikha Jain*, FA 349 of 2023, 19 Aug 2024 (https://www.livelaw.in/pdf_upload/12-life-insurance-corporation-of-india-vs-shikha-jain-563659.pdf) [Primary].
  4. Defamation: Bharatiya Nyaya Sanhita 2023 s.356, in force 1 Jul 2024 [Unverified, from memory]. A good-faith internal referral is defensible. A member-facing "fraud" accusation without evidence is not.
- **Fix (wording):**
  1. Internally, call them "document consistency signals", with severity "needs review" or "for information". Never say "fraud detected". Avoid the bare word "tampered" and say what was seen, for example: "Bill total ₹97,250 does not equal the sum of its lines ₹57,250."
  2. Cite clause 7.4 only in the internal reason, as the clause under which the claim is held for review. Never cite it in member letters unless the Fraud Monitoring Unit has concluded.
  3. A held claim's member letter is a neutral query letter (template 3(e)).
  4. Add an SIU referral action, an "SIU outcome" field, and a rule that rejection on fraud grounds needs SIU findings plus CRC approval.
  5. Keep the eval hook's `fraud_flags` name, because the grader fixes it.

### F6. High: no sum-insured check

- **Where:** `engine.ts` uses `sumInsuredPaise` only for the Smart room limit. Payable is never capped at the sum insured, or at the balance left after earlier claims in the policy year.
- **Rule:** the wordings define sum insured as "the maximum amount payable in a policy year" (clause 1.3 in all three plans). Overpayment above the balance is a payment error.
- **Fix:** add a final step capping payable at `min(payable, availableSumInsured)`. Take available sum insured, cumulative bonus and claims paid in the year from GetPolicy, or from a claims-history call if the core exposes one. If the balance is unknown, send the claim to query.

### F7. High: the statutory clock and interest are not tracked

- **Rule:** PPMC Part B para V.3(iii)(6): "Settlement of claims (other than cashless) shall be settled within fifteen days from submission of claim." [Primary, text checked] Para V.2(ii): interest at "bank rate plus 2 percent from the date of receipt of intimation to till the date of payment", paid suo motu [Primary]. No 45-day investigation extension applies to health claims under current text. The old 30 and 45 days came from the repealed Health Insurance Regulations 2016 [Secondary; absence confirmed in PPMC and HMC].
- **Gaps:**
  1. `docs/rollout.md` measures turnaround from "last document received", which is not the regulator's clock.
  2. The wordings' clause 7.3 ("Payment is made within 30 days of the last document") is out of date. That belongs to the fictional Starr wording, but a real reviewer would flag it.
  3. Clause 7.1 asks the member to submit documents within 30 days of discharge. PPMC Part B para V.1(ii) and Section 2 Ch V para 22 say no claim may be rejected or closed for missing documents or late intimation [Primary, per agent]. The engine correctly does not reject on lateness. Keep it that way.
- **Fix:** store `intimatedAt` and `submittedAt`. Show "days left of the 15-day settlement window" in the queue, and estimate interest owed on overdue claims. Change the rollout metric to "submission to payment".

### F8. Medium: query (deficiency) practice

- **Rules:**
  1. IRDAI (Protection of Policyholders' Interests, Operations and Allied Matters of Insurers) Regulations 2024 (20 Mar 2024), reg 23(4): call for "all necessary documents as specified in the policy document at one go", not piecemeal [Secondary text, https://www.legitquest.com/act/insurance-regulatory-and-development-authority-of-india-protection-of-policyholders-interests-operations-and-allied-matters-of-insurers-regulations-2024/FAF4]. Reg 22(1)(a): required documents must be listed in the policy.
  2. HMC para 17(c): insurers and TPAs collect documents from the hospital; "Policyholder shall not be required to submit the documents." [Primary, text checked] This rule is framed around intimation and applies most directly to cashless and network cases. For reimbursement, the member holds the originals, but the insurer should still try the hospital first.
- **Gap:** the engine's `query` mixes three different things. One is internal ("officer, please review"), for example a fraud signal, an unverified clause answer or a missing member record. One is a document deficiency, such as no admission date or no bill lines. One is a system problem, such as `POLICY_NOT_FOUND`. All three get the same label.
- **Fix:** split query reasons into `internal_review`, `document_deficiency` and `system`. Only `document_deficiency` produces an external letter. That letter lists every missing item in one go and goes to the hospital or TPA first, and to the member only where the document is theirs. Log "one query per claim" as a metric. A second query should need team-lead approval.

### F9. Medium: retention conflicts and audit integrity

- **Rules:**
  1. 2025 Maintenance of Information Regulations, Regulation 16 proviso: records kept "for a minimum period of 10 years or as per the extant legal requirements… whichever is later" [Primary].
  2. DPDP Rules 2025, Rule 8(3): personal data and processing logs kept at least one year. Act s.8(7): erase when the purpose is served unless another law requires retention, and IRDAI's 10 years is such a law.
  3. Rule 6(1)(e): security logs kept one year [Primary].
- **Gap:** `AuditEvent`, `OfficerAction` and `FraudSignal` cascade on claim delete (`prisma/schema.prisma`), and the eval hook deletes and recreates claims. `docs/data-residency.md` and `docs/architecture.md` already name this. The legal basis is the 10-year rule.
- **Fix:** keep the eval-hook behaviour for the grader only. For production, make audit rows non-cascading, with an INSERT-only database role, and set a 10-year retention schedule. Record which `LlmCall` inputs are retained. Ideally store only hashes and the model output.

### F10. Medium: DPDP readiness (most duties apply from about 13 May 2027)

- **Commencement:** DPDP Rules 2025, Rule 1. Rules 3, 5 to 16, 22 and 23 apply "eighteen months after" 13 Nov 2025, so about 13 May 2027 (sources differ on the 13th or 14th) [Primary]. The Act's commencement notice is G.S.R. 843(E) [Secondary, https://dpdpa.dcomply.in/updates/]. The only amendment so far is the Removal of Difficulties Order 2026, S.O. 5458(E), October 2026 (https://www.lexology.com/library/detail.aspx?g=f3b9229b-7a78-454e-83fc-1dd88bbe848c) [Secondary]. A MeitY proposal of Jan 2026 to shorten the runway was not notified [Secondary].
- **In force now:** the IT Act s.43A and the SPDI Rules 2011. Rule 3 treats "medical records and history" as sensitive personal data. Rule 7 allows transfer abroad only to a recipient with equal protection, and only where needed for a lawful contract or with consent (https://www.meity.gov.in/writereaddata/files/GSR313E_10511(1).pdf) [Unverified, from memory].
- **Duties that touch this product from May 2027:**
  1. s.8(3): data used to make a decision about the person must be complete, accurate and consistent. Page-level confidence, source links and officer verification are the evidence for this.
  2. Rule 6: encryption, access control, logs and monitoring.
  3. Rule 7: tell affected people "without delay", and give the Board a detailed report within 72 hours.
  4. Rights under ss.11 to 14, with grievances answered in at most 90 days (Rule 14(3)).
  5. Processor contracts under s.8(2).
  6. If Starr is designated a Significant Data Fiduciary: a DPO based in India, an annual impact assessment and audit, and Rule 13(3), which requires verifying that "algorithmic software … [is] not likely to pose a risk to the rights of Data Principals".
  7. Penalties up to ₹250 crore for security failures and ₹200 crore for breach-notification failures.
- **Lawful ground:** s.7(a) (data voluntarily provided for a specified purpose) fits a member submitting a claim reasonably well. Starr's proposal and claim forms also take consent. Neither covers model training or unrelated analytics, so the product must not use claim data to train models.
- **Health data:** the Act has no special category. Sensitivity matters only for SDF designation (s.10(1)) [Primary].

### F11. Medium: AI governance and human oversight

- **Position:** IRDAI has issued no binding AI rule. Office order IRDAI/GA&HR/ORD/MISC/90/06/2026 (17 Jun 2026) set up a 7-member Working Group on AI Governance. Its terms include explainable AI in claims and fraud prevention, and an AI audit framework (https://irdai.gov.in/document-detail?documentId=9565283) [Primary]. No recommendations were published as of 8 Dec 2026 [Secondary]. IRDAI also asked insurers by email on 20 May 2026 for AI cyber-risk readiness reports [Secondary].
- **Analogies (not binding on insurers):** the RBI FREE-AI report (13 Aug 2025, https://rbi.org.in/Scripts/PublicationReportDetails.aspx?ID=1306), and RBI model-risk guidance (3 Dec 2026, https://www.rbi.org.in/scripts/bs_viewcontent.aspx?Id=5240). The RBI guidance asks for human oversight, a kill switch, explainability scaled to the impact on the customer, disclosure, and a route to a human. The MeitY India AI Governance Guidelines (5 Nov 2025) are non-binding.
- **Assessment:** the design is well placed:
  - the LLM never computes money;
  - every line has a reason and a clause;
  - rulesets and the engine are versioned;
  - a shadow-mode pilot comes first;
  - an override always needs a reason.

  **Gaps:**
  1. The officer-sign-off rule is enforced only in docs (see F2).
  2. There is no on-screen disclosure that a figure was machine-proposed (draft in 3(c)).
  3. There is no kill switch to turn off the model and the fast lane.
  4. There is no bias monitoring by age, gender, language or document quality. The rollout already stratifies by plan, quality and language, so add age band and gender.
  5. `claude-opus-5-5` is not pinned to a dated snapshot in the docs. Record the model id per `LlmCall` (already done) and in the changelog.
  6. The fast lane (rollout weeks 9 to 12) must stay "officer signs each claim", and must never include rejections.

### F12. Medium: process realism (what a claims head will ask)

1. **Cashless is the main channel.** HMC para 15(a) tells insurers to keep reimbursement "at bare minimum and only in exceptional circumstances". Cashless runs to 1-hour authorisation and 3-hour discharge timelines (HMC paras 15(b) and 16) [Primary]. The brief scopes reimbursement, which is fine. Say in the pitch that pre-authorisation and discharge approval are the next use case, because that is where the regulator's clock bites hardest.
2. **The approve/partial threshold is not a legal concept.** Insurers settle a claim for an amount and send a deduction statement. "Approve with deductions" and "partial" are the same thing legally. Keep 5% for the grader, but label it "settled with minor deductions" and always send the deduction statement.
3. **Waiting periods.** These are capped at 36 months (Insurance Products Regulations 2024, Schedule III clauses 1.7 and 7) [Secondary text]. They must count continuous cover carried over through portability and migration (HMC paras 8, 11 and 12) [Primary]. The engine uses `firstPolicyStartDate` from the core. Confirm with Starr that the core field already reflects ported cover. Otherwise portability claims will be rejected wrongly, which is a common Ombudsman complaint.
4. **Moratorium.** Once 60 months of continuous cover have passed, a waiting-period or non-disclosure rejection is still possible for exclusions, but non-disclosure grounds fall away. The engine has no pre-existing-disease logic today. If one is added, it must check the moratorium.
5. **Missing adjudication elements** that real claims workflows include:
   - pre- and post-hospitalisation expenses;
   - sum insured, cumulative bonus and restoration (F6);
   - package rates and PPN or GIPSA tariffs at network hospitals (PPMC Schedule C 3.1(ix) requires disclosure of package rates);
   - day-care procedures (Annexure II is referenced but not modelled);
   - contribution across multiple policies (HMC para 18);
   - the claim intimation date;
   - the hospital's registration and eligibility check against the "hospital" definition;
   - KYC and bank details for payment;
   - TPA involvement.

   None blocks the hackathon. List them in the rollout plan as discovery items.
6. **Co-pay order** (after sub-limits) and **per-line rounding** follow the gold set. Note them as Starr conventions to confirm. They are not regulatory.
7. **Accident exemption by keyword** (MLC, RTA, ICD S/T codes) is reasonable. When accident detection decides an initial-waiting-period outcome, it should go to officer review, because medico-legal cases also involve police intimation.

### F13. Low: documentation accuracy

1. `docs/data-residency.md` section 7 asks compliance general questions. The answers now exist:
   - the 2025 Maintenance of Information Regulations (Reg 9(iii), Reg 16);
   - the 2026 cyber guidelines;
   - the 2024 operations master circular, which replaced the 2017 outsourcing regulations;
   - the DPDP phase dates.

   Update the section with them.
2. Cite IRDAI references correctly (HMC IRDAI/HLT/CIR/PRO/84/5/2024; PPMC IRDAI/PP&GR/CIR/MISC/117/9/2024).
3. The policy wording header "IRDAI Reg. No. 1XX" is fine for fiction. Letters must carry the real registration number, UIN and grievance contacts.

---

## 3. Draft texts (ready to paste; all are drafts, not legal advice)

Placeholders are in `{curly braces}`.

### (a) Terms of use for officers (workbench)

> **Claims Copilot: terms of use for Starr Health staff (pilot, draft)**
>
> 1. **You decide. The copilot proposes.** Every amount, deduction and decision on screen is a proposal produced by software. A claim is settled only when you approve it. Your approval is your decision, recorded under your name.
> 2. **Rejections need the Claims Review Committee.** You may propose a rejection, but no claim is rejected until the Claims Review Committee approves it, as IRDAI requires. The workbench will not send a rejection to the core system without that approval.
> 3. **Check before you approve.** Open the source page for any figure you rely on. Take extra care with handwritten or low-confidence pages, any consistency signal, and any line the copilot marks "check".
> 4. **Signals are not findings.** A consistency signal (for example, a bill total that does not match its lines) means "look closer". It is not proof of fraud. Do not use the word "fraud" in notes, remarks or messages to members or hospitals. Refer suspected cases to the Fraud Monitoring Unit using the referral button.
> 5. **Overrides need a reason.** When you change a decision or amount, choose a reason and add a note. Overrides improve the system and are reviewed weekly.
> 6. **Use for Starr claims work only.** Do not download, copy, photograph or share claim documents outside the workbench. Do not paste claim data into other tools, including chat assistants.
> 7. **Everything is logged.** Views, approvals, overrides and referrals are recorded in an audit log that is kept for at least 10 years and may be reviewed by Starr compliance and IRDAI.
> 8. **Report problems.** If a figure looks wrong, a page is missing, or you suspect a security issue, report it to {claims-ops contact} or {security contact} the same day.
>
> By signing in, you confirm you have read these terms and completed the copilot training.

### (b) Privacy notice and data processing note (pilot)

> **How Starr Health uses your claim documents (draft)**
>
> When you make a claim, Starr Health Insurance Ltd. ("we") processes the documents you or your hospital send us: bills, discharge summary, prescriptions, test reports and ID. These contain your name, age, health condition and treatment details.
>
> **Why:** only to assess and settle your claim, prevent errors and fraud, meet our legal duties, and handle any complaint about the claim. We do not use your claim documents to train AI models or for marketing.
>
> **How:** we use software, including AI, to read your documents and suggest how your policy applies. A trained Starr claims officer reviews every claim and makes the decision. No claim is rejected without approval of our Claims Review Committee.
>
> **Where:** your data is stored and processed in India {and processed by our service providers {names} in India, under contract}.
>
> **How long:** we keep claim records for at least 10 years, as insurance regulations require, and then delete them.
>
> **Your rights:** you can ask for a summary of the data we hold about you, ask us to correct it, ask us to erase data we no longer need to keep, and nominate someone to act for you. Contact our {Grievance Officer / Data Protection Officer}, {name}, at {email, phone}. We respond within {X} days and in any case within 90 days. If you are not satisfied, you can complain to the Data Protection Board of India.
>
> **Claim complaints:** see the grievance and Ombudsman details in your claim letter.
>
> *Pilot processing note (internal, for the record of processing):* data categories (identity, health, financial); purpose (claim adjudication support); lawful basis (data provided by the member for the claim, plus consent in the claim form); processors (hosting {Vercel, region bom1}, database {Neon, AWS ap-south-1}, model {Amazon Bedrock India profile, ap-south-1/ap-south-2}, queue {QStash: job ids only, no claim data}); retention (10 years for claim records and audit; model inputs not stored by the processor); security (TLS, encryption at rest, role-based access, append-only audit log, logs kept in India for at least 180 days); breach response (notify CERT-In within 6 hours and IRDAI, affected members without delay, Data Protection Board within 72 hours once applicable).

### (c) AI assistance disclaimer (on each proposed decision)

Officer view (short banner above the decision):

> **Proposed by Claims Copilot {engine version, ruleset version}.** Amounts are calculated by fixed rules from the policy wording; document fields were read by an AI model and may contain errors. Check source pages before approving. This is not a decision until you approve it. Rejections need Claims Review Committee approval.

Member-facing line (in every settlement or query letter):

> Your documents were read with the help of software, and your claim was reviewed and decided by a Starr Health claims officer. If you think anything was read or applied wrongly, contact us at {grievance contact} and a person will review it.

### (d) Rejection or partial settlement letter

> **Starr Health Insurance Ltd.** · IRDAI Reg. No. {number} · {address}
>
> {date}
>
> To: {member name} · Policy {policy number} ({plan name}, UIN {UIN}) · Claim {claim id}
> Patient: {patient name} · Hospital: {hospital} · Admitted {admission date}, discharged {discharge date}
>
> **Subject: {Settlement of your claim with deductions | Your claim cannot be paid}**
>
> Dear {member name},
>
> We have assessed your claim for ₹{billed}. **We will pay ₹{payable}.** {If reject: "We are unable to pay this claim."} {If partial: "The amount will be credited to your account ending {xxxx} by {date}."}
>
> **Why the amount differs from the bill**
>
> | Bill item | Billed | Paid | Reason | Policy clause |
> |---|---|---|---|---|
> | {Room rent, 4 days} | ₹{32,000} | ₹{24,000} | {Room rent is payable up to ₹6,000 per day} | {4.1} |
> | {Doctor visits} | ₹{8,000} | ₹{6,000} | {Paid in the same proportion as the room rent limit (6,000 / 8,000)} | {4.2} |
> | {Admission kit} | ₹{500} | ₹0 | {Listed as not payable} | {5.1} |
> | | | | **Co-payment {20}%: −₹{x}** | {6.1} |
> | **Total** | **₹{billed}** | **₹{payable}** | | |
>
> {For a rejection, replace the table with:} **Reason:** {e.g. "Treatment for cataract is payable only after 24 months of continuous cover from your first policy start date ({date}). Your admission on {date} falls within this period."} **Clause {3.2}:** "{verbatim clause text}". This decision was approved by our Claims Review Committee on {date}.
>
> The full policy wording is at {link}. Clause texts quoted above are taken from it word for word.
>
> **If you disagree**
> 1. Write to us: {Grievance Officer, email, phone, address}. We will reply within 14 days.
> 2. You can also register a complaint on Bima Bharosa: https://bimabharosa.irdai.gov.in/
> 3. If you are not satisfied with our reply, or we do not reply within 30 days, you can approach the Insurance Ombudsman within one year of our reply, free of charge, for claims up to ₹50 lakh: {Ombudsman office for your area, address} (list at https://www.cioins.co.in).
>
> {Member-facing AI line from 3(c).}
>
> Yours sincerely, {officer name}, Claims Department, Starr Health

Notes for implementers:
1. Generate the table from `LineItem` (billed, payable, reason, clauses) and the claim-level steps.
2. Quote clause text verbatim from the ruleset.
3. Never include consistency-signal text or the words fraud, tampered or suspicious.
4. Send the letter for every claim where payable < billed, including "approve" claims with minor deductions.

### (e) Query (deficiency) letter

> **Starr Health Insurance Ltd.** · {address} · {date}
>
> To: {hospital / TPA / member} · Claim {claim id} · Policy {policy number} · Patient {patient name}
>
> **Subject: Documents needed to complete claim {claim id}**
>
> Dear {name},
>
> We are processing claim {claim id}, received on {submission date}. To complete it, we need the following. This is the complete list; we will not ask for further documents unless something new comes to light in what you send.
>
> 1. {Final hospital bill with item-wise break-up, signed and stamped by the hospital}
> 2. {Discharge summary showing admission and discharge dates}
> 3. {Clearer copy of page {n} of the bill: the amounts are not readable}
>
> {If sent to the member:} We have already requested these from {hospital} on {date}. You only need to send them if you have them to hand.
>
> Please upload them at {link} or email {address}, quoting claim {claim id}. Your claim will not be closed or rejected only because these documents are late. We will settle it within the regulatory timeline once we have what we need.
>
> Questions: {contact}. Complaints: see our grievance process at {link}, Bima Bharosa (https://bimabharosa.irdai.gov.in/), or the Insurance Ombudsman.
>
> Yours sincerely, {officer name}, Claims Department

Rules:
1. Only `document_deficiency` query reasons generate this letter (F8).
2. List all items in one letter.
3. Address it to the hospital or TPA first.
4. Never mention internal review or consistency signals.

### (f) Outline for `docs/compliance.md`

```
# Compliance map (draft, not legal advice; to be confirmed by Starr compliance)

## 0. Status and owners
- Pilot data: synthetic only until sign-off. Owner: Starr compliance. Last reviewed: {date}.

## 1. Claims regulation (IRDAI)
| Requirement | Source | How the product meets it | Gap / owner |
|---|---|---|---|
| No repudiation without CRC approval | HMC IRDAI/HLT/CIR/PRO/84/5/2024 para 17(a); PPMC IRDAI/PP&GR/CIR/MISC/117/9/2024 Part B V.3(iii)(4) | Reject is a proposal; push blocked without CRC approval record | {built? y/n} |
| Reasons with clause reference for rejection or partial | HMC 17(b); PPMC V.3(iii)(5) | Line reasons + verbatim clause text; letter template | |
| No deductions beyond listed exclusions | PPMC Sec 2 para 16.3 | Unlisted non-payables paid by default, officer prompt | |
| Settle reimbursement within 15 days of submission; interest bank rate + 2% from intimation | PPMC Part B V.3(iii)(6), V.2(ii) | Clock shown in queue; interest estimate | |
| Documents collected from hospital; all at once | HMC 17(c); PPP Regs 2024 reg 23(4) | Single deficiency letter, hospital first | |
| No rejection for late documents or intimation | PPMC Part B V.1(ii) | Engine never rejects on lateness | |
| Waiting periods ≤ 36 months; portability credit; 60-month moratorium | Insurance Products Regs 2024 Sch III; HMC paras 8, 11–13 | Ruleset limits; first-start date from core includes ported cover | |
| Grievance 14 days; Bima Bharosa; Ombudsman ₹50 lakh, 1 year | PPMC Part B VI; Insurance Ombudsman Rules 2017 r.14, r.17 | Letter footer | |
| Claims decision-making not outsourced | Ops master circular IRDAI/PPGR/CIR/MISC/97/06/2024 para 21.1(iv)(b) | Officer approves every claim; vendor provides tooling only | |
| Fraud monitoring | IRDAI Insurance Fraud Monitoring Framework Guidelines 2025 | Signals feed FMU referral; neutral wording | |

## 2. Data location and records
| Records in India only | IRDAI Maintenance of Information Regs 2025 reg 9(iii) | Storage Mumbai; inference via Bedrock India profile | |
| Retention ≥ 10 years | same, reg 16 | Non-cascading audit; retention schedule | |
| Cyber security | IRDAI Information and Cyber Security Guidelines 2026; CERT-In Directions 2022 | Logs 180 days in India; 6-hour reporting; VAPT; CSP empanelment check | |

## 3. Personal data (DPDP Act 2023, DPDP Rules 2025; SPDI Rules 2011 until May 2027)
| Notice and lawful basis | s.5, s.7(a), Rule 3 | Privacy notice (docs/legal/privacy-notice.md) | |
| Accuracy for decisions | s.8(3) | Source links, confidence, officer check, evals | |
| Security safeguards | s.8(5), Rule 6 | ... | |
| Breach notification | s.8(6), Rule 7 | Incident runbook | |
| Rights and grievance (90 days) | ss.11–14, Rule 14 | Access/erasure procedure | |
| Processor contracts | s.8(2), Rule 6(1)(f) | DPA with each vendor | |
| SDF duties if designated | s.10, Rule 13 (DPIA, audit, algorithmic due diligence) | Annual model review | |

## 4. AI governance
- Human decision on every claim; no automated rejection; kill switch; model and ruleset versions logged; bias monitoring by age band, gender, language, document quality; IRDAI AI working group (Jun 2026) tracked.

## 5. Member-facing texts
- Links to docs/legal/: officer-terms.md, privacy-notice.md, ai-disclaimer.md, letter-settlement.md, letter-query.md.

## 6. Open questions for Starr compliance
1. Written acceptance of hackathon setup (synthetic data only).
2. CRC composition and how approvals are recorded.
3. Whether the core's first-start date includes portability credit.
4. Non-payable annexure in the live wordings (standard IRDAI lists?).
5. Proportionate deduction on ICU and non-differential-billing hospitals.
6. SDF designation status.

## 7. Change log
```

---

## 4. Fix work packages

These are three independent packages with no file overlap, for separate branches. Each must keep `bun test` green. None may change the eval hook's request or response shape (`src/lib/evals/hook.ts`).

### WP-A: Compliance docs and legal texts (docs only)

- **Files:**
  - new `docs/compliance.md`, using outline 3(f);
  - new `docs/legal/officer-terms.md`, `docs/legal/privacy-notice.md`, `docs/legal/ai-disclaimer.md`, `docs/legal/letter-settlement.md`, `docs/legal/letter-query.md`, using drafts 3(a) to 3(e);
  - edits to `docs/data-residency.md`: section 3 gets the verified hosting table from F1, section 7 gets the regulations now identified (F1, F9, F10, F13), and F9's 10-year retention goes in;
  - edits to `docs/rollout.md`: the turnaround metric moves to the submission-to-payment clock (F7), discovery items from F12 are added, and the go/no-go gains "Bedrock India profile live and eval-gated";
  - one link line in `docs/README.md`.
- **Done when:** every legal statement carries its source and date, the drafts carry "draft, not legal advice", and no code is changed.

### WP-B: Decision governance and engine rule fixes

- **Files:**
  - `src/lib/core/push.ts` and `push.test.ts`;
  - `src/lib/core/handlers.ts`;
  - `prisma/schema.prisma`, adding a `CrcApproval` model or `OfficerAction.action = "crc_approve"` with three approver ids, plus a migration, created with no database writes against any real DB;
  - `src/lib/adjudication/engine.ts`, `policies.ts` and `engine.test.ts`;
  - `src/lib/audit.ts`, if new event types need adding.
- **Changes:**
  1. `pushDecision` throws a permanent error unless an officer action exists for the latest adjudication. For `reject`, it also requires a CRC approval (F2).
  2. Unlisted model-labelled non-payables are paid, with a `check` flag (F4.1).
  3. Ruleset flags `proportionate.applyOnIcu` and `nonPayables` item-level exceptions (sterile gloves), both defaulting to current gold behaviour so `gold.test.ts` still passes, with tests for the real-deployment settings (F4.2, F4.3).
  4. Sum-insured cap step, sending the claim to query when the balance is unknown (F6). This must keep all 20 gold payables unchanged: check that the gold sums insured exceed the payables.
  5. Split `queryReasons` into `internal_review`, `document_deficiency` and `system` categories in the result (F8). This is additive, and the decision value is unchanged.
- **Done when:** `bun test src/lib/adjudication src/lib/fraud src/lib/core` passes, gold is unchanged, and new tests cover the push refusal and each flag.

### WP-C: Member letter generation

- **Files:** new `src/lib/letters/index.ts`, `src/lib/letters/settlement.ts`, `src/lib/letters/query.ts` and `src/lib/letters/letters.test.ts`. It only reads the existing types in `src/lib/types.ts` and does not modify them.
- **Changes:**
  1. Pure functions that build the settlement or rejection letter (3(d)) and the deficiency letter (3(e)) from an `AdjudicationResult` and member facts.
  2. Clause text comes verbatim from the ruleset.
  3. A filter removes every fraud or consistency-signal reason and the words fraud, tampered and suspicious.
  4. The letter is produced for any payable < billed.
  5. It includes the grievance, Bima Bharosa and Ombudsman block and the AI line.
  6. The output is plain text or Markdown. Wiring it into the workbench is out of scope, because the workbench UI is not built.
- **Dependency:** WP-B's query categories are optional. Until WP-B merges, the query letter takes an explicit list of missing documents as input.
- **Done when:** tests render letters for one gold partial (for example CLM013, with sub-limit and co-pay), one reject and one query. They assert clause text is quoted verbatim and that no fraud wording appears.

---

## 5. Sources not fully verified (for the compliance team)

1. The Insurance Fraud Monitoring Framework Guidelines 2025 reference number, and any evidence-standard or customer-communication clause. The IRDAI PDF was unreachable.
2. The exact text of the 2026 Cyber Security Guidelines' data-localisation clause. Annexure B could not be opened.
3. The present force of the 2020 proportionate-deduction limits (ICU, differential billing) after their repeal into the 2024 HMC.
4. Insurance Products Regulations 2024 and PPP Regulations 2024 clause wording, read through LegitQuest rather than the gazette.
5. Whether Vercel `bom1` keeps runtime logs in India.
6. Whether Bedrock serves Opus 5 in a single Mumbai region on `bedrock-mantle`. The two AWS pages disagree.
7. BNS s.356 and the CERT-In FAQ position on logs abroad, both stated from memory.

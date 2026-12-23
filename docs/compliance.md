# Compliance map

*Draft, not legal advice. To be confirmed by Starr Health's compliance and legal teams. Last reviewed 23 Dec 2026.*

This page maps each rule that applies to the copilot to its source, how the product meets it, and what is still missing. It is an engineering reading of public Indian regulation. Each source carries a confidence mark:

- **[Primary]**: the regulator's own text was read.
- **[Secondary]**: read through a law firm, vendor or news summary.
- **[Unverified]**: stated from memory or not confirmed on 23 Dec 2026.

Short names used below:

- **HMC**: IRDAI Master Circular on Health Insurance Business, Ref. IRDAI/HLT/CIR/PRO/84/5/2024, 29 May 2024 (https://irdai.gov.in/document-detail?documentId=4942918). Some earlier notes cite it as IRDAI/HLT/CIR/MISC/115/05/2024; that reference is wrong.
- **PPMC**: IRDAI Master Circular on Protection of Policyholders' Interests, Ref. IRDAI/PP&GR/CIR/MISC/117/9/2024, 5 Sep 2024 (https://irdai.gov.in/document-detail?documentId=5625747).
- **Ops circular**: IRDAI Master Circular on Operations and Allied Matters of Insurers, IRDAI/PPGR/CIR/MISC/97/06/2024, 19 Jun 2024.
- **Records Regulations 2025**: IRDAI (Maintenance of Information by the Regulated Entities and Sharing of Information by the Authority) Regulations, 2025, F. No. IRDAI/Reg/4/211/2025, notified 1 Jan 2025, Gazette 3 Jan 2025. They repeal the 2015 records regulations (Regulation 18).

## 0. Status and owners

1. **Pilot data is synthetic only until compliance signs off.** Owner: Starr compliance.
2. **The current deployment cannot process real claims.** Page images go to the Anthropic API, which runs outside India; the Records Regulations 2025 require claim records to stay in India. See section 2 and [data-residency.md](data-residency.md).
3. **Nothing reaches the core without an officer.** `pushDecision` in `src/lib/core/push.ts` refuses to send anything unless an officer approve or override is in force for the latest adjudication, and a rejection (or an amount above the officer's approval limit) also needs a sign-off by a different team lead. The team lead stands in for the Claims Review Committee in the pilot; a three-member CRC record is not modelled.
4. Last reviewed: 23 Dec 2026, by the engineering team. Not yet reviewed by Starr compliance.

## 1. Claims regulation (IRDAI)

| Requirement | Source | How the product meets it | Status |
|---|---|---|---|
| No claim repudiated without approval of the Claims Review Committee (CRC) | HMC para 17(a) and Ch II A.I(4)(b); PPMC Part B para V.3(iii)(4) [Primary] | A rejection is only a proposal; the core push is blocked without a CRC approval record (three approvers, date, clause) | Partly built. The push is blocked until a team lead other than the maker signs off a rejection (`src/lib/core/push.ts`). A three-approver CRC record is not built |
| Reasons with a clause reference for every rejection or partial settlement | HMC para 17(b); PPMC Part B para V.3(iii)(5) [Primary] | Every line already carries a reason and clause ids; letter template in [legal/letter-settlement.md](legal/letter-settlement.md), sent whenever payable is below billed | Line reasons built. Settlement, partial and query letters generated from the adjudication (`src/lib/letters`, letter dialog in the claim view) |
| No deductions beyond the listed exclusions | PPMC Section 2 para 16.3 [Primary, per research notes] | Lines the model labels non-payable but that match no listed item should be paid by default, with an officer prompt | Built behind a ruleset flag. The `irdai-strict` profile pays them with a `possible_non_payable` officer notice and pays sterile or surgical gloves (item-level exception). The default `gold` profile still removes them, to match the gold set ([adjudication.md](adjudication.md#rule-profiles)) |
| Proportionate deduction not applied to ICU, or at hospitals without room-category billing | IRDAI/HLT/REG/CIR/151/06/2020, 11 Jun 2020, repealed into HMC (Annexure-6, item 19); PPMC Schedule C para 3.1(ix) now requires disclosure only [Primary on the repeal; present force uncertain] | Ruleset flag, off for real deployment, on for the hackathon gold set | ICU part built behind `proportionate.applyOnIcu`: off in `irdai-strict`, on in the default `gold` profile. The room-category billing condition is not built, because no extracted fact says whether a hospital bills by room category |
| Settle reimbursement within 15 days of submission; interest at bank rate plus 2% from intimation, paid without being asked | PPMC Part B para V.3(iii)(6) and V.2(ii) [Primary] | Store intimation and submission dates; show days left in the queue; estimate interest on overdue claims | Built: `Claim.intimatedAt`, a 15-day chip in the queue (`src/lib/sla.ts`), and an estimated delay interest on `/metrics` (`BANK_RATE_PERCENT`). The fictional wordings' 30-day clause 7.3 is out of date |
| Documents collected from the hospital, and asked for all at once | HMC para 17(c) [Primary]; PPP Regulations 2024 (20 Mar 2024) reg 23(4) [Secondary] | One deficiency letter listing every item, to the hospital or TPA first: [legal/letter-query.md](legal/letter-query.md) | Template written. Query reasons are split into `internal_review`, `document_deficiency` and `system` in the result (`queryReasons`) |
| No rejection or closure for late documents or late intimation | PPMC Part B para V.1(ii); PPMC Section 2 Ch V para 22 [Primary, per research notes] | The engine never rejects on lateness | Built. Keep it this way |
| Waiting periods capped at 36 months; credit for ported cover; 60-month moratorium | Insurance Products Regulations 2024, Schedule III clauses 1.7, 7 and 8 [Secondary]; HMC paras 8, 11, 12 and 13 [Primary] | Ruleset limits; first policy start date taken from the core | Built for limits. Whether the core date includes ported cover is an open question |
| Payable never above the sum insured still available | Policy wordings, clause 1.3 ("the maximum amount payable in a policy year") | Final cap step; claim goes to query when the balance is unknown | Cap at the sum insured built (all profiles). Querying on an unknown balance is built in `irdai-strict` only; GetPolicy returns no balance, so the core adapter must supply `availableSumInsuredPaise` first |
| Grievances answered in 14 days; Bima Bharosa; Ombudsman up to ₹50 lakh within one year | PPMC Part B para VI.2(i) and VI.3(iii); HMC para 19 [Primary]; Insurance Ombudsman Rules 2017, rules 14 and 17 [Unverified for the current limit] | Block in the settlement letter template | Template written |
| Claims decision-making not outsourced | Ops circular para 21.1(iv)(b) [Primary] | Officer approves every claim; the vendor supplies tooling only | Built: the push gate above |
| Fraud monitoring: board-approved anti-fraud policy, Fraud Monitoring Unit, red-flag indicators | IRDAI Insurance Fraud Monitoring Framework Guidelines 2025, issued about 10 Oct 2025, in force 1 Apr 2026; reference number not confirmed [Secondary] | Signals are red-flag indicators for review, routed to the Fraud Monitoring Unit, in neutral wording; never in member letters | Signals built. The workbench says "signals needing review" and offers "Refer to SIU" and "Not a concern", each with a note. Engine reason text still cites clause 7.4 |
| Fraud must be proved by the insurer | NCDRC, *LIC v. Shikha Jain*, FA 349 of 2023, 19 Aug 2024 [Primary] | A rejection on fraud grounds needs Fraud Monitoring Unit findings plus CRC approval | Not built |

## 2. Data location and records

| Requirement | Source | How the product meets it | Status |
|---|---|---|---|
| Records of all claims, electronic copies included, held in data centres in India only | Records Regulations 2025, Regulation 9(iii) [Primary]. Supporting: IRDAI circular IRDAI/SUP/CIR/MISC/84/7/2025, 22 Jul 2025 [Secondary] | Storage in Mumbai (Neon on AWS ap-south-1, Vercel bom1); inference to move to the Amazon Bedrock India profile (ap-south-1 and ap-south-2 only), launched 29 Sep 2026 [Primary, checked 23 Dec 2026] | Storage built. Inference does not meet this today |
| Retention of at least 10 years, or longer if another law requires | Records Regulations 2025, Regulation 16 proviso [Primary] | Audit rows decoupled from claim deletion; INSERT-only audit role; 10-year schedule | Partly built. `AuditEvent` and `OfficerAction` use `ON DELETE RESTRICT`, triggers block updates and deletes, and a `claims_app` role has INSERT and SELECT only. The 10-year schedule is not built |
| Cyber security: cloud provider empanelled by MeitY with a valid STQC audit, NDA, deletion at contract end | IRDAI Information and Cyber Security Guidelines 2026, IRDAI/GA&HR/CIR/MISC/51/4/2026, 6 Apr 2026, Annexure A controls 149 to 151 [Primary] | Vendor checklist for Vercel, Neon, AWS and Upstash | Not done |
| ICT logs kept 180 days within India; incidents reported to CERT-In within 6 hours | CERT-In Directions under s.70B of the IT Act, 28 Apr 2022 [Unverified] | Log export to an India store | Not done. Whether Vercel keeps runtime logs in India is unverified |

## 3. Personal data

The Digital Personal Data Protection Act, 2023 and the DPDP Rules, 2025 (G.S.R. 846(E), notified 13 Nov 2025) apply in phases. Rules 3, 5 to 16, 22 and 23 apply from about 13 May 2027, eighteen months after notification (DPDP Rules, Rule 1) [Primary]. Until then, the IT Act s.43A and the SPDI Rules, 2011 apply; Rule 3 of those treats medical records as sensitive personal data [Unverified]. DPDP Act s.16(2) keeps stricter sectoral transfer rules in force, so the IRDAI in-India rule governs [Primary].

| Requirement | Source | How the product meets it | Status |
|---|---|---|---|
| Notice and lawful basis | DPDP Act s.5 and s.7(a); DPDP Rules, Rule 3 [Primary] | Privacy notice: [legal/privacy-notice.md](legal/privacy-notice.md). No claim data used to train models | Draft written |
| Accuracy of data used for a decision | DPDP Act s.8(3) [Primary] | Source-page links, page confidence, officer check, evals | Partly built (links and confidence) |
| Security safeguards | DPDP Act s.8(5); DPDP Rules, Rule 6 [Primary] | TLS, encryption at rest, role-based access, logs kept one year (Rule 6(1)(e)) | Partly built. SSO and roles planned |
| Breach notification: affected people without delay, the Board within 72 hours | DPDP Act s.8(6); DPDP Rules, Rule 7 [Primary] | Incident runbook | Not written |
| Rights and grievances, answered within 90 days | DPDP Act ss.11 to 14; DPDP Rules, Rule 14(3) [Primary] | Access, correction and erasure procedure, limited by the 10-year retention duty | Not written |
| Processor contracts | DPDP Act s.8(2); DPDP Rules, Rule 6(1)(f) [Primary] | Data processing agreement with each vendor | Not done |
| Personal data and processing logs kept at least one year | DPDP Rules, Rule 8(3) [Primary] | Covered by the 10-year IRDAI retention | Depends on the retention fix |
| Duties if Starr is designated a Significant Data Fiduciary: India-based DPO, annual impact assessment and audit, check that algorithmic software does not risk members' rights | DPDP Act s.10; DPDP Rules, Rule 13 [Primary] | Annual model review using the eval set | Not done. Designation status unknown |
| Penalties: up to ₹250 crore for security failures, ₹200 crore for breach-notification failures | DPDP Act, Schedule [Primary] | n/a | For awareness |

The only amendment to the Rules so far is the Removal of Difficulties Order 2026, S.O. 5458(E), October 2026 [Secondary]. A MeitY proposal of January 2026 to shorten the runway was not notified [Secondary].

## 4. AI governance

IRDAI has issued no binding rule on AI as of 23 Dec 2026. Office order IRDAI/GA&HR/ORD/MISC/90/06/2026 (17 Jun 2026) set up a Working Group on AI Governance, whose terms include explainable AI in claims and an AI audit framework [Primary]. No recommendations had been published as of 8 Dec 2026 [Secondary]. The RBI FREE-AI report (13 Aug 2025) and RBI model-risk guidance (3 Dec 2026) are used as good practice; they bind banks, not insurers.

What the product does or must do:

1. A human decides every claim, and no rejection is automated. Built: the core push gate in section 1.
2. The language model never computes money. Every line has a reason and a clause. Built.
3. Model id, prompt, ruleset and engine versions are logged per call and per adjudication. Built.
4. A disclaimer shows on every proposal and in every letter: [legal/ai-disclaimer.md](legal/ai-disclaimer.md). Draft written; shown on the proposal in the claim view.
5. A kill switch turns off the model and the fast lane. Not built.
6. Accuracy is monitored by age band, gender, language and document quality. The rollout plan stratifies by plan, quality and language; age band and gender are to be added.
7. The fast lane never includes rejections, and an officer still signs each claim. See [rollout.md](rollout.md).

## 5. Member-facing and staff texts

All in [docs/legal/](legal/), all drafts:

1. [officer-terms.md](legal/officer-terms.md): terms of use for officers, shown at `/legal/terms`.
2. [privacy-notice.md](legal/privacy-notice.md): privacy notice and processing note, shown at `/legal/privacy`.
3. [ai-disclaimer.md](legal/ai-disclaimer.md): officer banner and member line.
4. [letter-settlement.md](legal/letter-settlement.md): rejection or partial settlement letter.
5. [letter-query.md](legal/letter-query.md): documents-needed letter.

## 6. Open questions for Starr compliance

1. Written acceptance that the hackathon setup processes synthetic data only.
2. How the Claims Review Committee is composed, and how its approvals are recorded.
3. Whether the core's first policy start date already includes portability credit.
4. Which non-payable annexure the live wordings attach (the standard IRDAI lists pay sterile gloves, for example).
5. Whether proportionate deduction may be applied to ICU charges and at hospitals without room-category billing.
6. Whether Starr is, or expects to be, designated a Significant Data Fiduciary.
7. Whether Amazon Bedrock serves Claude Opus 5 in the single Mumbai region on the `bedrock-mantle` endpoint. Two AWS pages disagree; AWS should confirm in writing.

## 7. Sources not fully verified

1. The reference number of the Insurance Fraud Monitoring Framework Guidelines 2025, and any clause on evidence or customer communication. The IRDAI PDF was unreachable.
2. The exact data-localisation clause in the 2026 cyber security guidelines. Annexure B could not be opened.
3. The present force of the 2020 proportionate-deduction limits after their repeal into the HMC.
4. Clause wording of the Insurance Products Regulations 2024 and PPP Regulations 2024, read through LegitQuest rather than the gazette.
5. Whether Vercel `bom1` keeps runtime logs in India.
6. Bharatiya Nyaya Sanhita 2023 s.356 (defamation) and the CERT-In position on logs abroad, both stated from memory.

## 8. Change log

| Date | Change |
|---|---|
| 23 Dec 2026 | First version, from the engineering legal and regulatory review. Legal drafts added under docs/legal. |
| 23 Dec 2026 | Status column updated after the workbench PRs (#15, #16, #19): push gate and sign-off, letters, 15-day clock, signal wording, audit retention constraints, disclaimer. |

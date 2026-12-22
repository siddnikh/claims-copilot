# Findings: CLM001 to CLM010

All 10 gold payable amounts are reproduced exactly (10/10). Per-claim annotations are in
`/private/tmp/claude-501/s/512079491628/scratchpad/annotations/CLM001.json` to `CLM010.json`.

## 1. Adjudication conventions (with proof claims)

| # | Convention | Proven by |
|---|---|---|
| 1 | Billed amount = **sum of line items**, not the printed TOTAL. Gold `total_billed` is the line sum even when the printed total is tampered. | CLM008 (printed 97,250, gold billed 57,250) |
| 2 | A duplicated page of the **same** bill is counted once. | CLM007 (two copies of APO/2026/65010, gold billed 84,900) |
| 3 | Room days = billed days = discharge date minus admission date (nights). Every bill's "x N" equals that difference. | all 10 |
| 4 | Room limit 4.1: Smart = 1% (normal) / 2% (ICU) of sum insured per day; Family Floater 6,000/12,000; Senior Care 5,000/10,000. Room rent payable = limit x days when the rate is above the limit. A rate **equal** to the limit triggers nothing. | CLM003, 005, 008, 010 (capped); CLM001, 006 (at limit, no deduction); CLM002, 007 (ICU under limit) |
| 5 | Proportionate deduction 4.2 uses the **per-day rate ratio** limit/charged (identical to the total ratio because days are the same). Applied to nursing, doctor visit, surgeon, anaesthetist, OT only. Pharmacy, diagnostics, consumables, implants paid in full. | CLM003 (5/9), CLM005 (5/9), CLM008 (5/7), CLM010 (5/9) |
| 6 | **Rounding: each reduced line is rounded to the nearest rupee (half-up) individually, then summed.** Rounding only the final total, or flooring, gives the wrong answer. | CLM010: exact 44,144.44, per-line 1,777.78 -> 1,778 + 2,666.67 -> 2,667 gives gold 44,145. CLM008: 43,742.86 must round up to 43,743 (floor fails). CLM005: 1,333.33 -> 1,333 (ceil fails). |
| 7 | Non-payables 5.1 are removed at 100% before co-pay. | all |
| 8 | Co-pay 6.1 is applied last, on the amount after 4.x and 5.1 deductions. Senior Care 20% always. | CLM009: (125,700 - 600) x 0.8 = 100,080 |
| 9 | "query" claims still carry a full computed payable: the same rules applied to the line items. | CLM008 query, payable 43,743 |
| 10 | Gold `policy_clauses` lists the clauses that actually changed the amount: 5.1 whenever a non-payable exists; 4.1+4.2 when the room was capped; 6.1 when co-pay applied; 7.4 appears only in the reason text for query. | all |

Not exercised in CLM001-010 (no evidence either way here): 3.1 initial waiting, 3.2 specific waiting, 4.3 cataract sub-limit, Smart 10% co-pay at age >= 61, rounding of exact .50 values, co-pay rounding (CLM009 co-pay was an exact integer).

## 2. Decision rule

1. **query**: any 7.4 document problem (printed total != line sum, impossible dates, name/age mismatch, altered documents). Payable is still computed (convention 9). A plain duplicate page of the same bill is NOT a query trigger (CLM007 = approve).
2. **reject**: nothing payable (expected for 3.1/3.2 waiting-period or excluded cases; none in CLM001-010).
3. **partial**: payable < billed because of 4.1/4.2, 4.3 or 6.1, or because the 5.1 deduction is large.
4. **approve**: payable = billed, or payable < billed **only by a small 5.1 non-payable deduction**.

The approve/partial boundary for non-payable-only claims is not fully pinned down by the data:

| Claim | 5.1 deducted | % of billed | Gold |
|---|---|---|---|
| CLM004 | 250 | 0.70% | approve |
| CLM011 (gold only) | 250 | 0.22% | approve |
| CLM001 | 650 | 1.25% | approve |
| CLM007 | 1,000 | 1.18% | approve |
| CLM006 | 1,200 | 1.40% | approve |
| CLM017 (bill checked) | 2,050 (3 items) | 1.54% | approve |
| CLM002 | 3,000 (3 items) | 9.12% | **partial** |

Item count and item type do not explain it (CLM017 and CLM002 both have 3 non-payable items; every item type in CLM002 also appears in some approve claim). The rule is a threshold: either an absolute deduction between 2,050 and 3,000 (for example 2,500), or a ratio between 1.54% and 9.12% (for example 5%, that is payable >= 95% of billed). Claims 21-60 may separate the two; a 5% ratio threshold is the simplest rule consistent with all 20 gold rows.

## 3. Document layout notes (for an extraction prompt)

All documents are English, no Hindi in CLM001-010. Every PDF is a single page, image-only (150 dpi JPEG, about 1250x1770 px, speckle noise, slight skew). Phone photos (.jpg) show the page on a coloured background with rotation up to about 10 degrees. File names and order carry no meaning; doc type must be classified from content.

1. **Final bill** ("FINAL BILL / INVOICE"): hospital name top-left with "City | GSTIN ..." below. Key-value block: Bill No (prefix APO/, SUN/, SHR/ + /2026/ + 5 digits), Bill Date, Patient, Age / Sex ("52 / F"), Policy No, Admitted, Discharged, Room ("Single room @ Rs 5,000/day x 6" or "ICU @ Rs 5,400/day x 2"). Then a "Particulars | Amount (Rs)" table with monospace amounts "30,000.00", a rule, TOTAL, and "Authorised signatory S. Patil". Room type and per-day rate are only in the Room header line. With skewed scans the amount column can sit up to one row higher than its label; map by row order and check against the total.
2. **Discharge summary**: hospital name, "DISCHARGE SUMMARY", fields Name, Age ("52 years"), Sex, IP No, Date of admission, Date of discharge, Diagnosis (with ICD-10 code in brackets), Procedure, Treating doctor, then "Course in hospital" boilerplate. Accident history appears as an extra line ("History: road traffic accident on the day of admission (MLC No. recorded)", CLM009).
3. **Member ID card** (always a phone photo): dark header "STARR HEALTH INSURANCE", fields Member, Policy No, Plan, DOB, Sum insured. No gender or policy start date on the card.
4. **Prescription** (always a phone photo): printed header "Dr. X MBBS, MS" + hospital; handwritten (script font) Name, Date (= discharge date), 3 "Rx" lines. The drug list is generic and often unrelated to the diagnosis (eye drops for pneumonia or typhoid), and the doctor often differs from the treating doctor. This is template noise, not a fraud signal in gold.
5. **Lab report**: "Precision Diagnostics Lab", "Patient: name  Collected: date (= admission date)", Haemoglobin, Total WBC, Platelets, Creatinine. Missing in 5 of 10 claims without consequence.
6. Ages are calendar-year difference (2026 minus birth year), on the documents AND in the core system: CLM002 DOB 1985-12-10 is 41 on the bill, the discharge summary and members.json `Age`, although the exact age at admission (2026-10-02) is 40. For the Smart co-pay boundary (61 "at admission") it is untested which one gold uses; members.json `Age` is the likely source.
7. members.json (core system) shape: `{claim_id: {PolicyNumber, Plan: SMART|FAMILY|SENIOR, MemberName, Age, Gender, DateOfBirth, SumInsured, FirstPolicyStartDate}}`, all values strings. For CLM001-010 name, policy, plan, DOB and sum insured agree exactly with the ID card. Gender is only available there and on bills/discharge summaries.
8. Waiting periods: every CLM001-010 admission is at least 73 days after FirstPolicyStartDate (CLM010: 73 days; CLM009: 248 days) and none is a 3.2 condition, so 3.1/3.2 never bite here.

## 4. Fraud and tamper patterns seen

1. **Printed total inflated versus line items** (CLM008): line sum 57,250, printed TOTAL 97,250 (one digit changed, +40,000). Gold: query, 7.4, payable computed on line items.
2. **Duplicate page of the same bill** (CLM007): scan_01.pdf and scan_02.pdf are the same image of bill APO/2026/65010 (different PDF bytes, so file hashes do not catch it; compare bill number and amounts). Gold: dedupe and approve; not a fraud outcome.
3. No name, age, gender, policy-number or date inconsistencies across documents in CLM001-010. Patient name, policy number and dates agree on every document of every claim.
4. Benign noise that should NOT be flagged: prescribing doctor differs from treating doctor; prescription drugs do not match the diagnosis; missing lab report; one-year age rounding (CLM002).
5. Other patterns visible in the gold reasons outside my range (not verified by me): CLM016 "Discharge date before admission date on documents (clause 7.4)".

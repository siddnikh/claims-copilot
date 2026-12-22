# Findings: CLM011 to CLM020

All 10 claims reproduce the gold `payable_amount` exactly from the documents (10 of 10). Per-claim files: `scratchpad/annotations/CLM011.json` to `CLM020.json`. The builder that transcribes the bills and runs the calculation is `scratchpad/annotations/tmp/build_011_020.py`.

| Claim | Plan | Gold decision | Gold payable | Computed | Rules that bite |
|---|---|---|---|---|---|
| CLM011 | Smart, SI 10L | approve | 114,500 | 114,500 | 5.1 (telephone 250) |
| CLM012 | Smart, SI 3L | partial | 40,000 | 40,000 | 5.1, 4.3 (40k) |
| CLM013 | Senior, SI 3L | partial | 24,000 | 24,000 | 5.1, 4.3 (30k), 6.1 20% |
| CLM014 | Senior, SI 10L | partial | 56,080 | 56,080 | 5.1, 6.1 20% |
| CLM015 | Smart, SI 10L | partial | 59,845 | 59,845 | 4.1, 4.2, 5.1 |
| CLM016 | Smart, SI 10L | query | 40,000 | 40,000 | 7.4 dates; 4.1, 4.2, 5.1, 4.3 |
| CLM017 | Smart, SI 5L | approve | 131,400 | 131,400 | 5.1 (2,050) |
| CLM018 | Senior, SI 10L | partial | 24,000 | 24,000 | 5.1, 4.3 (30k), 6.1 20% |
| CLM019 | Family, SI 10L | partial | 33,522 | 33,522 | 4.1, 4.2, 5.1; duplicate page deduped |
| CLM020 | Family, SI 3L | partial | 35,000 | 35,000 | 5.1, 4.3 (35k) |

Member data: each `member` block is copied verbatim from `members.json`. It agrees with the ID card in all 10 claims on name, policy number, plan, DOB, gender and sum insured. Its `Age` field equals age at admission.

## 1. Adjudication conventions

1. **Order of operations.** Start from the bill's line items, counting each bill once. Remove 5.1 non-payables. Apply the 4.1 room cap and the 4.2 proportionate deduction line by line. Sum the result, apply the 4.3 cataract sub-limit, then apply the 6.1 co-pay. Proven by CLM013 and CLM018 (min(admissible, 30,000) = 30,000, then x 0.8 = 24,000), and by CLM016 (4.2 first, then the 40,000 cap).
2. **Room limit is per day.** Compare the bill's per-day rate with the plan's per-day limit. Smart Health uses 1% of sum insured per day for a normal room and 2% for ICU (CLM015: 1% of 10,00,000 = 10,000). Family Floater is 6,000/12,000 and Senior Care is 5,000/10,000. Payable room rent is limit x days.
3. **The cap applies only above the limit.** A rate equal to the limit gets no deduction: CLM011 (10,000 = 10,000), CLM012 (3,000 = 3,000) and CLM020 (6,000 = 6,000).
4. **Proportion = limit / actual per-day rate.** It applies only to nursing, doctor visit, surgeon, anaesthetist and OT. Pharmacy, implants, consumables and diagnostics stay whole (CLM015, CLM016, CLM019).
5. **Rounding is half-up to the rupee, per line.** Each pro-rated line is rounded, then the lines are summed.
   - CLM015: 1,777.78 rounds to 1,778 and 2,666.67 to 2,667, giving 59,845. Rounding only the final total would give 59,844, which does not match gold.
   - CLM019: 888.89 rounds to 889 and 1,333.33 to 1,333, giving 33,522. Using ceiling instead would give 33,523, so the rule is round-to-nearest, not ceiling.
   - The co-pay results in this batch are all whole numbers (24,000 and 56,080).
6. **Days come from the bill's "x N" quantity.** N equals discharge date minus admission date (midnights): CLM014 is 21 to 27 = 6, CLM015 is 4, CLM019 is 2. Cataract day-care stays are x 1. For CLM016 the document dates are tampered (the difference is negative), so use the bill's x 1.
7. **The cataract sub-limit is per eye, after all other deductions.** It is 40,000 for Smart (CLM012, CLM016), 35,000 for Family (CLM020) and 30,000 for Senior (CLM013, CLM018). In every cataract claim the admissible amount is far above the cap, so the cap always binds.
8. **Co-pay.**
   - Senior Care takes 20% on every claim (CLM013, CLM014, CLM018).
   - Smart Health takes 10% only if the patient is 61 or older at admission. None of this batch qualifies: ages are 58, 46, 41, 59 and 58.
   - Family Floater has no co-pay (CLM019, CLM020).
   - Age is computed from the ID-card DOB and the admission date, and it matches the age printed on the bill and discharge summary in all 10 claims.
9. **Query claims still carry a payable.** In CLM016 the payable is computed exactly as for a clean claim, and the decision becomes "query". Gold's `policy_clauses` for CLM016 list 4.1, 4.2, 4.3 and 5.1, but not 7.4 (7.4 appears only in the reason text).
10. **Duplicate pages of the same bill are deduplicated, not queried.** In CLM019, scan_03.pdf and scan_04.pdf render pixel-identical, with the same bill number. Gold's `total_billed` is 45,150 (one copy) and the decision is "partial", not "query". The CLM001-010 annotator found the same for CLM007.
11. **Waiting periods use the first policy start date, and 3.2 is inclusive.** CLM016 has first policy start 2024-10-16 and admission 2026-10-16, exactly 24 months, and gold pays the cataract. So 3.2 is satisfied when admission >= start + 24 months (same calendar day counts). The other cataract claims are well clear: CLM012 starts 2022-02-14, CLM013 2024-05-18, CLM018 2023-04-29, CLM020 2023-07-07. 3.1 (30 days) is far from binding on all 10 claims.
12. **Gold `total_billed` equals the printed bill total.** For CLM016, gold's `admission_date` and `discharge_date` are the true, untampered values (2026-10-16 to 2026-10-17). The 10-17 date appears on no document.

## 2. Decision rule

1. **query:** a document-integrity problem under 7.4. This batch has impossible dates (CLM016). CLM008 in the other batch had a bill total that does not match its line items. Query takes priority over everything else, and the payable is still computed.
2. **reject:** none in this batch. It would apply when nothing is payable, for example inside a 3.1/3.2 waiting period, or for a 5.2 exclusion.
3. **partial:** any of 4.1/4.2, 4.3 or 6.1 reduces the amount (CLM012-016, CLM018-020). It also applies when non-payables alone are a large share of the bill: CLM002 removed 3,000 of 32,900 (9.1%).
4. **approve:** the only deduction is 5.1 non-payables and they are small.
   - CLM011: 250 of 114,750 (0.2%). CLM017: 2,050 of 133,450 (1.5%).
   - In CLM001-010: 0.7% to 1.4%.
   - So "approve" does not mean payable equals billed.
   - The exact threshold lies somewhere between 1.5% and 9.1% of billed (or between 2,050 and 3,000 in absolute terms). The data cannot pin it more precisely. A 5% ratio is a reasonable working rule.
5. **Gold `reason` strings.** The 4.2-only claims use "Payable as per policy" (CLM015, CLM019). When 4.3 or 6.1 bites, the reason names it ("Cataract sub-limit INR X (clause 4.3)", "Co-pay 20% (clause 6.1)"). 5.1 is listed in `policy_clauses` on every claim, even when no line is non-payable.

## 3. Document layout (for an extraction prompt)

All documents are synthetic renderings: single-page PDFs with no text layer, or phone photos (.jpg) of a page on a coloured background, rotated a few degrees. There is speckle noise everywhere, and random words are set in italics; the italics are not meaningful. All text in claims 011-020 is English: **no Hindi appears in this batch**. File names carry no meaning: a `scan_*.pdf` can be a bill, discharge summary or lab report, and an `IMG_*.jpg` can be any type.

1. **Final bill.** A "FINAL BILL / INVOICE" page under the hospital name, with "City | GSTIN 27AAACS####Q1Z5" beneath it.
   - The header is a two-column key/value block: Bill No (format `PFX/2026/#####`, e.g. SUN, LOT, CIT, APO), Bill Date, Patient, Age / Sex ("58 / F"), Policy No, Admitted, Discharged, and Room ("Single room @ Rs 10,000/day x 3" or "ICU @ Rs 7,000/day x 6").
   - Below that is a "Particulars | Amount (Rs)" table with amounts like 30,000.00, then a TOTAL line, then "Authorised signatory" with a cursive "S. Patil".
   - Line labels come from a fixed vocabulary: Room rent, Nursing charges, Doctor visit charges, Surgeon fees, Anaesthetist fees, OT charges, Implants, Pharmacy, Diagnostics, Consumables, plus 5.1 items (Telephone charges, Admission kit, Diet charges for attendant, Toiletries, Documentation charges, Attendant charges, Cosmetic charges).
   - On skewed pages the amount column drifts up to about half a line below its labels (CLM017). Pair labels and amounts by order, and check that the counts match.
2. **Discharge summary.** The hospital name, then "DISCHARGE SUMMARY", then a key/value block: Name, Age ("58 years"), Sex, IP No (IP######), Date of admission, Date of discharge, Diagnosis with ICD-10 code ("Pneumonia (J18.9)", "Cataract (H25.9)", "Acute appendicitis (K35.8)", "Dengue fever (A90)", "Fracture of radius (S52.5)"), Procedure, and Treating doctor.
   - A templated "Course in hospital" paragraph follows.
   - Accident cases add "History: road traffic accident on the day of admission (MLC No. recorded)" (CLM017). This matters for the 3.1 accident exemption.
3. **Member ID card.** Always a photo: a dark header band reading "STARR HEALTH INSURANCE", then Member, Policy No (STH#######), Plan ("Starr Smart Health", "Starr Family Floater" or "Starr Senior Care"), DOB (ISO format) and "Sum insured: Rs 1,000,000". It is the only document carrying plan, DOB and sum insured.
4. **Prescription.** Always a handwritten photo. It has a printed doctor header ("Dr. K. Raman MBBS, MS") and the hospital name, then handwritten "Name:", "Date:" (ISO, usually the discharge date) and three "Rx" lines.
   - The drugs come from a fixed pool (Paracetamol 650, Pantoprazole 40, Amoxiclav 625, Ibuprofen 400 SOS, Lactulose 15ml HS, Moxifloxacin eye drops) regardless of diagnosis. Eye drops after an appendectomy are template noise, not fraud.
   - The prescriber often differs from the treating doctor on the discharge summary. Gold ignores this.
   - The handwriting is a clean script font and fully legible in this batch.
5. **Lab report.** "Precision Diagnostics Lab", then "Patient: <name>  Collected: <admission date>", then Haemoglobin, Total WBC, Platelets and Creatinine. There is no age or sex. It is absent in CLM014, CLM016, CLM017 and CLM018.
6. **Pack-wide artefacts that are not signals.** Every hospital, whatever its city (Jaipur, Lucknow, Chennai), has a GSTIN starting with 27 (Maharashtra). Italic words are random. The signatory is always "S. Patil".

## 4. Fraud and tamper patterns seen

1. **Impossible dates (CLM016, which leads to query).** Discharge 2026-10-14 is before admission 2026-10-16. The shifted date appears consistently on the bill (Discharged and Bill Date), the discharge summary and the prescription date. The true discharge in gold is 2026-10-17, so the tamper moved the discharge date back 3 days on every document. Cross-document consistency therefore does not prove validity: check that discharge >= admission and that the bill date >= admission on each document.
2. **Duplicate bill page (CLM019, deduplicated, no query).** The same bill (SUN/2026/96594) is submitted as two files that are byte-different but pixel-identical. Detect it by bill number and content, not by file hash. Count it once.
3. **Not seen in this batch:** total mismatch (that pattern is in CLM008), and name, age or gender mismatches across documents. Names, ages and genders are consistent across every document in CLM011-020, and printed ages match DOB at admission.

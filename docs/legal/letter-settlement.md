# Letter template: rejection or partial settlement

*Draft, not legal advice. 23 Dec 2026. To be approved by Starr Health compliance before any letter is sent. Placeholders are in {curly braces}.*

## When to send it

Send this letter for every claim where the payable amount is less than the billed amount, whatever the decision label. That includes claims the engine labels "approve" because the deduction is under 5% of the bill: in law, any deduction is a partial disallowance and needs written reasons.

Source: IRDAI Master Circular on Health Insurance Business, IRDAI/HLT/CIR/PRO/84/5/2024, 29 May 2024, para 17(b), and Master Circular on Protection of Policyholders' Interests, IRDAI/PP&GR/CIR/MISC/117/9/2024, 5 Sep 2024, Part B para V.3(iii)(5): "In case, the claim is repudiated or rejected or disallowed partially, details shall be communicated to the claimant along with full details giving reference to the specific terms and conditions of the policy document." No mandated letter format remains in force: the 2021 circular IRDAI/HLT/MISC/CIR/102/04/2021 was repealed by the 2024 health master circular (Annexure-6, item 52).

## Template

**Starr Health Insurance Ltd.** · IRDAI Reg. No. {number} · {address}

{date}

To: {member name} · Policy {policy number} ({plan name}, UIN {UIN}) · Claim {claim id}
Patient: {patient name} · Hospital: {hospital} · Admitted {admission date}, discharged {discharge date}

**Subject: {Settlement of your claim with deductions | Your claim cannot be paid}**

Dear {member name},

We have assessed your claim for ₹{billed}. **We will pay ₹{payable}.** {If reject: "We are unable to pay this claim."} {If partial: "The amount will be credited to your account ending {xxxx} by {date}."}

**Why the amount differs from the bill**

| Bill item | Billed | Paid | Reason | Policy clause |
|---|---|---|---|---|
| {Room rent, 4 days} | ₹{32,000} | ₹{24,000} | {Room rent is payable up to ₹6,000 per day} | {4.1} |
| {Doctor visits} | ₹{8,000} | ₹{6,000} | {Paid in the same proportion as the room rent limit (6,000 / 8,000)} | {4.2} |
| {Admission kit} | ₹{500} | ₹0 | {Listed as not payable} | {5.1} |
| | | | **Co-payment {20}%: −₹{x}** | {6.1} |
| **Total** | **₹{billed}** | **₹{payable}** | | |

{For a rejection, replace the table with:} **Reason:** {for example, "Treatment for cataract is payable only after 24 months of continuous cover from your first policy start date ({date}). Your admission on {date} falls within this period."} **Clause {3.2}:** "{verbatim clause text}". This decision was approved by our Claims Review Committee on {date}.

The full policy wording is at {link}. Clause texts quoted above are taken from it word for word.

**If you disagree**

1. Write to us: {Grievance Officer, email, phone, address}. We will reply within 14 days.
2. You can also register a complaint on Bima Bharosa: https://bimabharosa.irdai.gov.in/
3. If you are not satisfied with our reply, or we do not reply within 30 days, you can approach the Insurance Ombudsman within one year of our reply, free of charge, for claims up to ₹50 lakh: {Ombudsman office for your area, address} (list at https://www.cioins.co.in).

Your documents were read with the help of software, and your claim was reviewed and decided by a Starr Health claims officer. If you think anything was read or applied wrongly, contact us at {grievance contact} and a person will review it.

Yours sincerely,
{officer name}, Claims Department, Starr Health

## Notes for implementers

1. Generate the table from `LineItem` (billed, payable, reason, clauses) and the claim-level steps such as co-pay.
2. Quote clause text verbatim from the ruleset.
3. Never include consistency-signal text, and never use the words fraud, tampered or suspicious.
4. A rejection letter goes out only after the Claims Review Committee approval is recorded.

## Sources for the "If you disagree" block

1. Insurer grievances resolved within 14 days, with reasons that refer to policy terms: PPMC IRDAI/PP&GR/CIR/MISC/117/9/2024, 5 Sep 2024, Part B para VI.2(i).
2. Ombudsman details in grievance responses: PPMC Part B para VI.3(iii); HMC IRDAI/HLT/CIR/PRO/84/5/2024, 29 May 2024, para 19. Neither strictly requires them in the claim letter itself; they are included as good practice.
3. Ombudsman limit of ₹50 lakh and the one-year window: Insurance Ombudsman Rules, 2017, rules 14 and 17 (as amended). Confirm the current limit with Starr compliance before use.

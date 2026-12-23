# How Starr Health uses your claim documents

*Draft, not legal advice. Pilot version, 23 Dec 2026. Starr Health's compliance and legal teams must approve this text before it is shown to members.*

*Accuracy condition: the "Where" paragraph below is true only once model processing runs in India (the Amazon Bedrock India profile, see [docs/data-residency.md](../data-residency.md)). The hackathon deployment sends page images to a model outside India, so it must process synthetic claims only, and this notice must not be published for it.*

When you make a claim, Starr Health Insurance Ltd. ("we") processes the documents that you or your hospital send us: bills, discharge summary, prescriptions, test reports and ID. These contain your name, age, health condition and treatment details.

## Why we use them

We use them only to assess and settle your claim, prevent errors and fraud, meet our legal duties, and handle any complaint about the claim. We do not use your claim documents to train AI models or for marketing.

## How we use them

We use software, including AI, to read your documents and suggest how your policy applies. A trained Starr claims officer reviews every claim and makes the decision. No claim is rejected without the approval of our Claims Review Committee.

## Where your data is kept

Your data is stored and processed in India {and processed by our service providers {names} in India, under contract}.

## How long we keep it

We keep claim records for at least 10 years, as insurance regulations require, and then delete them.

## Your rights

You can ask for a summary of the data we hold about you, ask us to correct it, ask us to erase data we no longer need to keep, and nominate someone to act for you. Contact our {Grievance Officer / Data Protection Officer}, {name}, at {email, phone}. We respond within {X} days, and in any case within 90 days. If you are not satisfied, you can complain to the Data Protection Board of India.

## Complaints about a claim

See the grievance and Ombudsman details in your claim letter.

## Sources behind this notice

1. Records in India only: IRDAI (Maintenance of Information by the Regulated Entities and Sharing of Information by the Authority) Regulations, 2025, F. No. IRDAI/Reg/4/211/2025, notified 1 Jan 2025, Regulation 9(iii). Retention of at least 10 years: same regulations, Regulation 16 proviso.
2. No rejection without Claims Review Committee approval: IRDAI Master Circular on Health Insurance Business, IRDAI/HLT/CIR/PRO/84/5/2024, 29 May 2024, para 17(a).
3. Notice, lawful basis and rights: Digital Personal Data Protection Act, 2023, ss.5, 7(a) and 11 to 14; DPDP Rules, 2025 (G.S.R. 846(E), 13 Nov 2025), Rules 3 and 14(3) (90-day grievance limit). Most of these Rules apply from about 13 May 2027. Until then the IT Act s.43A and the SPDI Rules, 2011 apply.
4. Breach notification to the Board within 72 hours: DPDP Rules, 2025, Rule 7, from about 13 May 2027.
5. CERT-In reporting within 6 hours and ICT logs kept for 180 days in India: CERT-In Directions under s.70B of the IT Act, 28 Apr 2022. Stated from memory and not re-verified on 23 Dec 2026.

## Pilot processing note

*Internal, for Starr's record of processing. Not shown to members: the `/legal/privacy` page renders the notice only up to this heading.*

| Item | Entry |
|---|---|
| Data categories | Identity, health, financial |
| Purpose | Claim adjudication support |
| Lawful basis | Data provided by the member for the claim (DPDP Act s.7(a)), plus consent in the claim form |
| Processors | Hosting: {Vercel, region bom1}. Database: {Neon, AWS ap-south-1}. Model: {Amazon Bedrock India profile, ap-south-1 and ap-south-2}. Queue: {QStash, job ids only, no claim data} |
| Retention | 10 years for claim records and audit; model inputs not stored by the processor |
| Security | TLS, encryption at rest, role-based access, append-only audit log, logs kept in India for at least 180 days |
| Breach response | Notify CERT-In within 6 hours and IRDAI; affected members without delay; Data Protection Board within 72 hours once that duty applies |

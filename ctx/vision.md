# Vision

## What this is
A claims copilot for Starr Health, an Indian health insurer. It reads a claim's documents (hospital bill, discharge summary, prescriptions, lab reports, member ID; scanned PDFs and phone photos, some handwritten), applies the policy wording, flags fraud, and proposes a decision with a payable amount. A claims officer verifies and decides. The decision is pushed to Starr's legacy SOAP core system.

## Context
Built for the India AI Open (Round 2, FDE track). The brief is in `docs/brief.md`. The automated graders call `POST /api/eval/claims` with hidden claims, including planted fraud.

## Who it's for
Starr Health claims officers. Today each one reads 10 to 40 pages per claim and applies room-rent caps, waiting periods, co-pay and non-payables by hand. Starr processes 40,000 claims a month.

## The pain
Turnaround is 4 days and the regulator wants it faster. Manual reading is slow, inconsistent between officers, and misses tampered or duplicated documents.

## First user's journey
An officer opens the queue and picks a claim. They see a proposed decision and payable amount. Every bill line shows what was paid, what was cut, why, and the policy clause it came from. Clicking any extracted field opens the source page. Fraud signals are shown with their evidence. The officer approves, or overrides with a reason, and the decision reaches the core system. The magic moment: the officer trusts the number without re-reading the file.

## Ideal end state
Most clean claims are decided in minutes with one officer click. Officers spend their time on queried and suspicious claims. Every automated and human decision is auditable. Policy changes (new claim types, new co-pay rules) ship as rule changes with updated evals in hours.

## Principles
- The LLM reads documents and interprets clause text. It never computes money. Every rupee comes from deterministic rules with a reason and a clause.
- Every number links to a source page.
- Data stays in India.

## Not doing
- Auto-paying claims without an officer in the loop.
- Replacing the core system.

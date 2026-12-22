# Brief: Starr Health claims copilot (India AI Open, Round 2)

Starr Health processes 40,000 claims a month. Each claim means an officer reading 10 to 40 pages (hospital bills, discharge summary, prescriptions, lab reports, ID), applying policy rules (room rent capping, waiting periods, co-pay, non-payable items), spotting fraud and deciding. Turnaround is 4 days and the regulator wants it faster. Deploy a claims copilot into their environment. Their core system is a legacy SOAP service, data must stay in India, and the client will change the scope mid-week.

## Expected architecture
Document ingestion with OCR or a vision model (async, queued) → deterministic rules engine plus LLM clause reasoning with citations → fraud signals → officer workbench → SOAP core adapter → audit log and evals.

## Provided
- 60 synthetic claim files (scanned PDFs, phone photos, some handwritten, some duplicated or tampered), 3 policy wordings, a gold set of 20 claims. Pack: https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832538736-starr_claims_v1.zip (`make data`).
- Mock core system (SOAP/XML, 2 to 6 s responses, expiring sessions): https://d1zpa9eaxy19y4.cloudfront.net (operations at /; username `sandbox`, password `starr-sandbox`).

## Test hook (keep exactly; enabled by an env flag)
`POST /api/eval/claims` with `{"claim_id", "policy_number", "files": ["<url>", ...], "network": true}` downloads the files and queues the claim, returning `{"status_url"}`. `GET` on the status URL returns `{"status": "queued|processing|ready|failed", "result": {"decision": "approve|partial|reject|query", "payable_amount", "fields": {"patient_name", "admission_date", "discharge_date", "diagnosis", "total_billed"}, "fraud_flags": ["duplicate_bill|impossible_dates|total_mismatch|name_age_mismatch", ...]}}`. Decisions: approve = pay in full, partial = pay less than billed, reject = nothing payable, query = send back to an officer. Hidden claims are sent one after another, including planted fraud.

## Mandatory
- M1 Discovery, architecture and rollout plan: a pilot with 5 officers, success metrics, risks, data residency approach.
- M2 Ingestion: multi-file upload, page classification (bill, discharge, prescription, ID, other), structured extraction (patient, admission and discharge dates, diagnosis, line items with amounts). Async with retries and progress.
- M3 Adjudication: deterministic rules (proportional room-rent deduction, co-pay, sub-limits, waiting periods, non-payables) plus LLM interpretation of policy clauses with citations. A payable amount with a reason on every line.
- M4 Fraud and quality signals: duplicate bills across claims, impossible dates, totals that don't match their lines, name or age mismatches between documents.
- M5 Officer workbench: a queue; a claim view where every extracted field links to its source page; approve or override with a reason (logged); turnaround metrics.
- M6 Core integration: SOAP adapter with session handling, retries and idempotency, pushing decisions and reconciling status.
- M7 Change request (unlocks 23 Dec, 10:00 AM): a new claim type and a new co-pay rule, shipped with a changelog and updated evals.

## Good to have
- G1 Reproducible evals: field-level F1, payable amount error, decision accuracy, ₹ cost per claim, latency per step.
- G2 Audit trail of every automated and human decision.

## Bonus
Handwritten Hindi documents; officer chat grounded on one claim's documents; Docker Compose install for on-prem.

## Scoring
Discovery 8 · Extraction 18 · Adjudication 20 · Fraud 10 · Workbench 12 · Core adapter 10 · Change request 12 · Evals and engineering 10 · Bonus +30.

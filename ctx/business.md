# Business

## Model
Enterprise deployment into the client's (Starr Health's) environment. For this project the "customer" is a hackathon jury playing Starr Health.

## Target customer
Starr Health's claims operations: the head of claims pays; claims officers use it.

## Success signals
- Scoring on hidden claims: field accuracy, payable amount accuracy with correct citations, fraud catches with few false alarms.
- Pilot metrics (see docs/rollout.md once written): turnaround per claim, officer override rate, payable error versus officer final decision, cost per claim in INR.

## Scoring weights (from the brief)
Discovery/architecture/rollout 8, extraction 18, adjudication 20, fraud 10, officer workbench 12, core adapter 10, change request 12, evals and engineering 10, bonus up to +30 (handwritten Hindi, grounded officer chat, Docker Compose on-prem install).

## Deadlines
- The change request unlocks in the portal on 23 Dec 2026, 10:00 AM: a new claim type and a new co-pay rule, shipped with a changelog and updated evals.
- The walkthrough will ask: which decisions were kept out of the LLM and why, how an officer can trust a number, and how the change request was handled.

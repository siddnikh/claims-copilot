# Docs

Start with [how-it-works.md](how-it-works.md) for the pictures, then [walkthrough.md](walkthrough.md) for the three walkthrough questions and the demo script.

## Understand the system

| File | What it covers |
|---|---|
| [how-it-works.md](how-it-works.md) | Pipeline diagram, claim lifecycle state diagrams, the grader hook sequence, the payable waterfall with CLM013 and CLM015 worked through, and what the model does versus what code does |
| [walkthrough.md](walkthrough.md) | Answers to "what was kept out of the LLM", "how can an officer trust a number" and "how is the change request handled", plus a 5-minute demo script |
| [decisions.md](decisions.md) | The 15 main design decisions, each with context, choice and trade-off |
| [architecture.md](architecture.md) | Component reference: status, queue guarantees, extraction, engine, fraud, workbench screens, SOAP adapter, idempotency, paise, audit chain, known gaps |
| [adjudication.md](adjudication.md) | Rules engine reference: rule order with gold evidence, decision rules, query reason categories, rule profiles, fraud and trust checks, how to add a claim type or co-pay rule |

## Deploy and operate

| File | What it covers |
|---|---|
| [onprem.md](onprem.md) | On-prem Docker Compose install: hardware sizing for 40,000 claims a month, install, TLS proxy, backups, upgrades, air-gapped hosts |
| [data-residency.md](data-residency.md) | What data exists, where it is stored and processed, the inference residency gap, verified India hosting options, redaction, security controls, pilot gate |
| [rollout.md](rollout.md) | Discovery questions, assumptions, the 5-officer pilot, success metrics, go/no-go, change management for policy changes, risks |
| [compliance.md](compliance.md) | Draft compliance map (IRDAI, DPDP, CERT-In) with sources and status |
| [legal/](legal/) | Draft texts: [officer terms](legal/officer-terms.md), [privacy notice](legal/privacy-notice.md), [AI disclaimer](legal/ai-disclaimer.md), [settlement letter](legal/letter-settlement.md), [query letter](legal/letter-query.md) |

## Evidence and history

| File | What it covers |
|---|---|
| [../evals/README.md](../evals/README.md) | How to reproduce the evals, metric definitions, adding change-request cases, latest baseline and run history |
| [brief.md](brief.md) | The client brief from Starr Health and the scoring |
| [reviews/security.md](reviews/security.md) | Security review (SSRF, cost exhaustion, hook squatting, audit tamper resistance); drove PRs #3, #4, #6 and #10 |
| [reviews/performance.md](reviews/performance.md) | Latency, cost and reliability review; drove PRs #1, #5 and #10 |
| [reviews/ux.md](reviews/ux.md) | Officer workflow research and the workbench screen spec; drove PRs #9, #14, #15, #16 and #19 |
| [reviews/legal.md](reviews/legal.md) | Legal and regulatory review; drove PRs #7, #8 and #13 |

The reviews are kept as written, so some findings in them are already fixed. Ground truth for the rules lives in `data/gold/FINDINGS_001_010.md` and `data/gold/FINDINGS_011_020.md`.

# Docs

| File | What it covers |
|---|---|
| [brief.md](brief.md) | The client brief from Starr Health and the scoring |
| [architecture.md](architecture.md) | The six components, audit log and evals; flow and sequence diagrams; queue design, idempotency, money in paise, versioned adjudications, source-page links; what is kept out of the LLM; how an officer can trust a number; known gaps |
| [rollout.md](rollout.md) | Discovery questions for claims ops, IT, compliance and SIU; assumptions; the 5-officer pilot (shadow, assisted, selective fast lane); success metrics with baselines and proposed targets; go/no-go; risks; change management for policy changes |
| [compliance.md](compliance.md) | Draft compliance map (IRDAI, DPDP, CERT-In) with sources, dates and status, plus the draft legal texts in [legal/](legal/): officer terms, privacy notice, AI disclaimer, settlement and query letters |
| [data-residency.md](data-residency.md) | What data exists, where it is stored and processed today, the inference residency gap, the in-region and on-prem paths, redaction, security controls, and DPDP Act and IRDAI areas to confirm |
| [onprem.md](onprem.md) | On-prem Docker Compose install: hardware sizing for 40,000 claims a month, install, TLS reverse proxy, backups, upgrades, air-gapped hosts |

Related ground truth: `data/gold/FINDINGS_001_010.md` and `data/gold/FINDINGS_011_020.md` record the adjudication conventions and fraud patterns inferred from the gold set, which the architecture and rollout docs rely on.

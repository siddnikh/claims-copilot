# Data residency

The brief requires that data stays in India. This document lists what data the copilot holds, where each piece is stored and processed in the hackathon deployment, where that deployment falls short, and the path to a deployment that meets the requirement.

**The gap, stated plainly:** in the hackathon deployment, page images and clause text are sent to the Anthropic API for inference, and that inference does not run in India. Storage is in India; model processing is not. Everything else in this document either confirms the in-India parts or describes how to close that gap.

## 1. What data exists

| Data | Contents | Table or location |
|---|---|---|
| Claim documents | Raw bytes of bills, discharge summaries, prescriptions, lab reports, member ID cards (scans and photos) | `Document.bytes`, with `sha256` and `sourceUrl` |
| Page extractions (PHI) | Patient name, age, gender, diagnosis with ICD-10 code, procedure, dates, hospital, line items | `Page.extraction`, `ExtractedField`, `LineItem`, `Claim.fields` |
| Member data | Name, DOB, gender, policy number, plan, sum insured, first policy start date, from core GetPolicy | `Claim.member`, `core.policy_fetched` audit payload |
| Decisions | Adjudication versions, fraud signals with evidence, officer actions with reasons, core submissions | `Adjudication`, `FraudSignal`, `OfficerAction`, `CoreSubmission` |
| Audit | Every automated and human event with payload | `AuditEvent` |
| Operational | Job ids, kinds, attempts, error text; model call tokens, cost and latency | `Job`, `LlmCall` |
| Queue messages | `{jobId}` only | QStash |

## 2. Where it is stored and processed today

| Component | Location | What passes through it |
|---|---|---|
| Vercel functions | Region `bom1` (Mumbai), set in `vercel.json` | All request handling and job execution, so all claim data in memory |
| Neon Postgres | AWS `ap-south-1` (Mumbai) | All stored data in section 1, including document bytes |
| Document bytes | In Postgres, not a separate object store | Kept in the same Mumbai database on purpose, so there is one place to secure, back up and delete |
| QStash | Not hosted in India | Job ids only. Payloads are stored in Postgres; QStash never sees claim data |
| Anthropic API | Not in India | Each page image or PDF page, and (planned) clause text plus the question about it. Model outputs come back to Mumbai and are stored there |
| Starr core (SOAP) | Starr's environment | Policy lookups and decisions |
| Logs | Vercel platform logs | Must not contain claim data; see section 6 |

Points to verify before the pilot: where Vercel stores build artefacts and function logs for a `bom1` project, and Neon's backup location for an `ap-south-1` project.

## 3. Production path for inference

Closing the gap means running page reading and clause interpretation on a model endpoint in India. Options to evaluate, in order of least change to the code:

1. **Claude through a cloud provider's India region.** Some cloud providers offer Claude models in regions in India. Before committing, verify for the exact model we use: that it is offered in an India region, that requests are served in that region without cross-region routing or inference profiles that can send traffic elsewhere, and what the provider's data-processing terms say. If all three hold, only the client configuration in `src/lib/extraction` changes.
2. **Other models hosted in India.** Vision-capable models served by an Indian cloud region or an Indian provider. These need their own eval run on the gold set and on handwritten and Hindi pages before they replace the current model.
3. **On-prem in Starr's environment.** Docker Compose with Postgres and the Next.js app, which runs jobs in-process against the Postgres `Job` table when `QSTASH_TOKEN` is unset. This install is built: see [onprem.md](onprem.md) (`make onprem-up`). Model calls go to whatever `ANTHROPIC_BASE_URL` names, so an India-hosted or on-site endpoint that speaks the Anthropic Messages API plugs in without code changes, and `ALLOW_OFFSHORE_INFERENCE=false` blocks the fallback to `api.anthropic.com`. A self-hosted vision model service is not part of the compose file yet.

Whichever option is chosen, the eval set decides: an in-region model ships only if its field accuracy and payable error on the gold and pilot sets are within agreed limits of the current model.

### Verified hosting options for Claude (checked 23 Dec 2026)

| Option | India only? | Our model (`claude-opus-5-5`) available? | Notes and source |
|---|---|---|---|
| Amazon Bedrock, India geographic profile (`in.` model ids), launched 29 Sep 2026 | Yes. Requests "route only between ap-south-1 and ap-south-2", and logs stay in the calling region | **No** for Opus 5.5. **Yes** for Claude Opus 5 (`in.anthropic.claude-opus-5`), Sonnet 5.6 (`in.anthropic.claude-sonnet-5-6`), Sonnet 5, Haiku 5.5 and Haiku 4.5 | Recommended path. Bedrock becomes the processor and does not store prompts by default for these models. Moving means switching model and re-running the evals. Sources: https://aws.amazon.com/blogs/machine-learning/amazon-bedrock-expands-claude-model-availability-to-india-cross-region-inference/ ; https://docs.aws.amazon.com/bedrock/latest/userguide/geographic-cross-region-inference.html ; https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html |
| Amazon Bedrock, global profile called from Mumbai | No. Routes to any AWS commercial region | Yes | Does not meet the rule |
| Google Vertex AI | No Claude in asia-south1 or asia-south2; the nearest region is Tokyo | n/a | https://docs.cloud.google.com/gemini/platform/resources/locations |
| Microsoft Foundry | No India region (Global Standard or US Data Zone only) | n/a | https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-from-partners |
| Anthropic API direct (current setup) | No. `inference_geo` accepts `global` or `us` only, and workspace storage is in the US | Yes | Acceptable only for synthetic data, or with Starr's written risk acceptance on de-identified data. Inputs and outputs are deleted within 30 days by default; flagged content can be kept up to 2 years, even under zero data retention. Sources: https://platform.claude.com/docs/en/manage-claude/data-residency ; https://platform.claude.com/docs/en/manage-claude/api-and-data-retention ; https://privacy.claude.com/en/articles/7996866 (updated 1 Jul 2026) |
| Models hosted in India by Indian providers | Yes | Different model | Sarvam Vision 2.1, BharatGen Patram 1.5 (open-weight, 7B), or open-weight vision models on Mumbai GPUs. Vendor claims, untested by us |
| Redacting personal data before a non-India call | Lowers exposure only | Yes | Does not meet the rule: bills with a diagnosis are still claim records |

Unresolved: for Opus 5 and Sonnet 5, the Bedrock region table and the Opus 5 model card disagree about single-region Mumbai availability on the `bedrock-mantle` endpoint. AWS should confirm in writing.

## 4. Redaction options for any non-India processing

If Starr allows some processing outside India during a transition, these options reduce what leaves. Each costs extraction quality and needs an eval run.

1. **Send only the pages that need the model.** Classify pages with an in-region model or a simple classifier first, and keep ID cards in India (their fields can come from core GetPolicy instead).
2. **Mask identity regions before sending.** Run in-region OCR to find the patient name, policy number and IP number, black them out on the image, and fill those fields from the core member record. Bills and discharge summaries remain readable for amounts and diagnosis.
3. **Text-only clause questions.** Clause interpretation can be sent as wording plus a diagnosis or line description, with no name, age or policy number.

Honest limit: page images are PHI. Redaction lowers the exposure but does not remove it, because diagnosis and hospital remain. The durable answer is option 1, 2 or 3 in section 3.

## 5. Security controls

### Encryption

1. In transit: TLS for browser to Vercel, Vercel to Neon, Vercel to QStash and the model API, and to the core. QStash requests to `/api/jobs/run` and `/api/jobs/sweep` are signature-verified.
2. At rest: Neon encrypts storage at rest. For production, confirm whether Starr requires customer-managed keys, which may decide between Neon and a database in Starr's own cloud account.

### Retention and deletion

1. **Claim records are kept for at least 10 years.** IRDAI (Maintenance of Information by the Regulated Entities and Sharing of Information by the Authority) Regulations, 2025, notified 1 Jan 2025, Regulation 16 proviso: records are kept "for a minimum period of 10 years or as per the extant legal requirements… whichever is later". This covers claim documents, extracted data, decisions, officer actions and the audit log. The DPDP Rules, 2025 (13 Nov 2025) add a minimum of one year for personal data and processing logs (Rule 8(3)) and for security logs (Rule 6(1)(e)), from about 13 May 2027. DPDP Act s.8(7) requires erasure once the purpose is served unless another law requires retention; the IRDAI 10 years is such a law.
2. **Until a schedule is approved, nothing is deleted automatically.** Starr compliance sets the schedule per data class, starting from the 10-year minimum.
3. **The audit log must survive claim deletion.** Deleting a claim today cascades to its documents, pages, extracted fields, lines, adjudications, jobs, and also to `AuditEvent`, `OfficerAction` and `FraudSignal` (`prisma/schema.prisma`). That breaks the 10-year rule. The eval hook deletes and recreates claims, so the cascade stays for the grader only. Production needs non-cascading audit relations, an INSERT-only database role for the audit writer, and a 10-year retention schedule.
4. **Model inputs.** Record which `LlmCall` inputs are retained; ideally store only input hashes and the model output. Confirm the model provider's retention terms (see the hosting table in section 3) in the compliance sign-off.

### Access control and audit

1. Officers authenticate through Starr's SSO (planned). Roles: officer (own queue), team lead (all claims, metrics), compliance (read-only audit), admin (ruleset releases).
2. Database credentials are held only by the app and job worker. The production audit writer gets INSERT without UPDATE or DELETE on `AuditEvent`.
3. Every officer view of a claim's documents and every action is written to `AuditEvent` (planned for views; built for system events).
4. The eval hook is off unless `EVAL_HOOK_ENABLED=true` and must be off in production.

## 6. Keeping claim data out of places it should not be

1. Queue messages carry job ids only (`src/lib/queue/index.ts`).
2. Error text stored in `Job.lastError` and logs must not include page content or extraction JSON. Handlers throw errors with ids and short reasons; this needs a review once extraction and core modules land, because SOAP faults and model errors can echo input.
3. No analytics or error-tracking service outside India receives request bodies.

## 7. Regulation that applies

*Draft, not legal advice. Identified on 23 Dec 2026; to be confirmed by Starr compliance. The full map, with how the product meets each rule and what is missing, is in [compliance.md](compliance.md).*

**IRDAI**

1. **Records in India only.** IRDAI (Maintenance of Information by the Regulated Entities and Sharing of Information by the Authority) Regulations, 2025, F. No. IRDAI/Reg/4/211/2025, notified 1 Jan 2025, Regulation 9(iii): records "pertaining to all the policies issued and all claims made in India shall be held in data centres located and maintained in India only", including those held in electronic mode. The current Anthropic API inference path does not meet this. IRDAI circular IRDAI/SUP/CIR/MISC/84/7/2025 (22 Jul 2025) repeated the point for foreign reinsurer branches [secondary source].
2. **Retention.** The same regulations, Regulation 16 proviso: at least 10 years (section 5).
3. **Outsourcing.** The 2017 outsourcing regulations were replaced by the Master Circular on Operations and Allied Matters of Insurers, IRDAI/PPGR/CIR/MISC/97/06/2024, 19 Jun 2024. Para 21.1(iv)(b) bars outsourcing "Decision making… in underwriting and claims functions", so an officer must decide every claim.
4. **Cyber security.** IRDAI Information and Cyber Security Guidelines 2026, IRDAI/GA&HR/CIR/MISC/51/4/2026, 6 Apr 2026, replacing the 24 Apr 2023 guidelines. Annexure A controls 149 to 151 ask whether the cloud provider is MeitY-empanelled with a valid STQC audit, and require an NDA and deletion at contract end.
5. **AI in claims.** No binding rule as of 23 Dec 2026. A Working Group on AI Governance was set up by office order IRDAI/GA&HR/ORD/MISC/90/06/2026 on 17 Jun 2026.

**Digital Personal Data Protection Act, 2023 and DPDP Rules, 2025**

1. **Dates.** The Rules were notified on 13 Nov 2025 (G.S.R. 846(E)). Rules 3, 5 to 16, 22 and 23 apply eighteen months later, about 13 May 2027. Until then the IT Act s.43A and the SPDI Rules, 2011 apply; those allow transfer abroad only to a recipient with equal protection, and only where needed for a lawful contract or with consent [stated from memory].
2. **Transfers abroad.** Act s.16(2) keeps stricter sectoral rules in force, so the IRDAI in-India rule governs. Rule 15 has no list of barred countries yet. Rule 13(4) can bar Significant Data Fiduciaries from sending specified data out of India.
3. **Duties as a data fiduciary from May 2027.** Accuracy of data used for a decision (s.8(3)), security safeguards (Rule 6), breach notification to affected people without delay and to the Board within 72 hours (Rule 7), rights requests answered within 90 days (Rule 14(3)), and contracts with every processor (s.8(2)).
4. **Significant Data Fiduciary.** If Starr is designated: an India-based DPO, an annual impact assessment and audit, and checks that algorithmic software is "not likely to pose a risk to the rights of Data Principals" (Rule 13(3)).

**CERT-In**

1. Directions under s.70B of the IT Act, 28 Apr 2022: ICT logs kept for 180 days within Indian jurisdiction, and incidents reported within 6 hours [stated from memory, not re-verified]. Whether Vercel keeps `bom1` runtime logs in India is unverified.

The pilot does not start on real claims until compliance has confirmed these and signed off the deployment option in section 3.

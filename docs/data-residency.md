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
3. **On-prem in Starr's environment.** Docker Compose with Postgres, the Next.js app, a job worker that polls the `Job` table instead of QStash, and a self-hosted vision model. The code is already structured for this: jobs run as plain processes against Postgres when `QSTASH_TOKEN` is unset. Today `docker-compose.yml` runs only Postgres; the app, worker and model services are not built yet.

Whichever option is chosen, the eval set decides: an in-region model ships only if its field accuracy and payable error on the gold and pilot sets are within agreed limits of the current model.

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

1. Retention periods per data class are to be set by Starr compliance (discovery question). Until then, nothing is deleted automatically.
2. Deleting a claim cascades to its documents, pages, extracted fields, lines, adjudications and jobs. The audit relation also cascades today, which conflicts with an append-only audit log; production needs audit retention decoupled from claim deletion, and audit rows retained for their own period.
3. Model inputs and outputs: confirm the model provider's retention terms (and zero-retention options) before the pilot, and record them in the compliance sign-off.

### Access control and audit

1. Officers authenticate through Starr's SSO (planned). Roles: officer (own queue), team lead (all claims, metrics), compliance (read-only audit), admin (ruleset releases).
2. Database credentials are held only by the app and job worker. The production audit writer gets INSERT without UPDATE or DELETE on `AuditEvent`.
3. Every officer view of a claim's documents and every action is written to `AuditEvent` (planned for views; built for system events).
4. The eval hook is off unless `EVAL_HOOK_ENABLED=true` and must be off in production.

## 6. Keeping claim data out of places it should not be

1. Queue messages carry job ids only (`src/lib/queue/index.ts`).
2. Error text stored in `Job.lastError` and logs must not include page content or extraction JSON. Handlers throw errors with ids and short reasons; this needs a review once extraction and core modules land, because SOAP faults and model errors can echo input.
3. No analytics or error-tracking service outside India receives request bodies.

## 7. Regulation: areas to confirm with Starr's compliance team

We are not stating legal conclusions here. These are the areas we expect Starr's compliance team to rule on before the pilot.

**Digital Personal Data Protection Act, 2023**

1. Whether Starr's existing notice and consent to policyholders covers processing of claim documents by this system and by a model provider.
2. Rules on transferring personal data outside India under the Act and any rules notified under it, and whether they permit the hackathon setup at all for real data.
3. Obligations that may apply to Starr as a data fiduciary: purpose limitation, security safeguards, breach notification, and handling of data principal requests (access, correction, erasure), and how the copilot supports them.
4. Whether Starr is or may be designated a significant data fiduciary, and what additional duties follow.
5. Contract terms needed with each processor (hosting, database, queue, model provider).

**IRDAI**

1. Requirements on outsourcing of claim-related activities and on where policyholder data and records must be held.
2. Information and cyber security expectations for insurers that apply to a new system handling claims data.
3. Record retention requirements for claim files and decision records.
4. Any expectations on the use of automated or AI-assisted tools in claim decisions, including explainability to the policyholder and human oversight.

The pilot does not start on real claims until compliance has answered these and signed off the deployment option in section 3.

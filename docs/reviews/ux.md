# Claims copilot: officer workbench UX review and build spec

Reviewer scope: workflow realism, screen spec, guidance copy, accounts, accent colour, landing page. Read-only review of the repo as of commit `34b79cd`. Nothing in the repo was edited.

Sources read: `docs/brief.md`, `docs/architecture.md`, `docs/adjudication.md`, `docs/rollout.md`, `ctx/*.md`, `prisma/schema.prisma`, `src/lib/types.ts`, `src/lib/adjudication/engine.ts`, `src/lib/pipeline/process.ts`, `src/lib/pipeline/index.ts`, `src/lib/fraud/checks.ts`, `src/lib/core/push.ts`, `src/lib/extraction/*`, `src/lib/audit.ts`, `src/app/page.tsx`, `src/app/globals.css`, `src/app/layout.tsx`, `node_modules/next/dist/docs` (proxy, authentication). Web research on Indian reimbursement claims, IDP review tools, and T3 Code's theme (sources inline).

---

## 1. Summary

1. **The planned flow (queue, claim view, approve or override, metrics) matches the core of a claims processor's job, but it covers only the "billing scrutiny and decide" half.** Real reimbursement processing also has a completeness check, a deficiency-letter loop (pending documents), medical review, investigation referral, and a sign-off rule for rejections. Without these, an officer has to leave the tool for a third of their day.
2. **"Highlighted source regions" cannot be built on today's data.** `ExtractedField.bbox`, `ExtractedField.sourceText` and `LineItem.bbox` exist in the schema but nothing writes them; `PageExtractionSchema` asks the model for no coordinates or quotes. `ExtractedField.confidence` is a copy of the page's overall confidence, not a per-field score. The spec below links every value to its page today and adds the region box only when a backend change (B1, section 8) provides it. It never draws a box it does not have.
3. **"Query" means two different things.** In the brief, `query` means "send back to an officer". In Indian claims operations, a query is a deficiency letter to the member or hospital. The workbench needs both, as separate states: "Needs officer review" (the copilot's query) and "Awaiting documents" (the officer's query).
4. **The regulatory clock changed.** Since the IRDAI master circular of 5 Sep 2024, a reimbursement claim must be settled within 15 days of submission, and no claim may be rejected for missing documents. Rejections (full or partial repudiation) need Claims Review Committee approval and a cited clause. The queue's SLA chip and the decision rules should use these, not the brief's "4 days".
5. **How an officer can trust a number:** a payable waterfall that sums exactly (billed → each deduction with its clause → payable), every row of it clickable down to bill lines, every line to its page, every clause to its verbatim wording, and a version footer showing the engine and ruleset that produced it. Section 3.3 specifies it.
6. **Schema gaps for the workbench:** no `User` model, no assignment, no reason category on overrides, no per-line override detail, no "first opened" timestamp, no deficiency/query record. All are listed in section 8 with the smallest change that covers them.
7. **Accent colour:** T3 Code's accent is a royal blue at oklch hue 264 (`oklch(0.488 0.217 264)` light, `oklch(0.571 0.21 264)` dark, from `pingdotgg/t3code` `apps/web/src/index.css`). Full shadcn tokens are in section 6. `globals.css` currently has no `.dark` block and no chart, sidebar or status tokens.
8. **Accounts:** invite-link sign-in with password, stateless encrypted session cookie, three roles, 8-hour shift session with 30-minute idle lock. No email service needed, so no claim-adjacent data leaves India. SSO is the production path.
9. **Build plan:** four packages (foundation, queue and intake, claim view and decisions, metrics/audit/chat). Package 1 owns every schema and shared-component change so the other three never touch the same file.

---

## 2. Workflow findings

### 2.1 How one reimbursement claim is processed in India (research)

Sourced from the IRDAI Master Circular on Health Insurance (29 May 2024), the IRDAI policyholder-protection master circular (5 Sep 2024), CAG Report No. 1 of 2022 on TPAs, and Paramount TPA's deficiency list. Links are in section 2.4.

| Step | Who | What they check |
|---|---|---|
| 1. Intimation | Member | Reports the claim by call, app or email |
| 2. Inward and scanning | Inward clerk | Files received, split into documents |
| 3. Registration | Clerk / processor | Claim number, policy and member matched; name, age, gender, relationship checked |
| 4. Completeness check | Processor | Claim form A/B, discharge summary, final bill with breakup, receipts, pharmacy bills with prescriptions, investigation reports, implant invoices, ID/KYC (KYC needed when payout is ₹1 lakh or more), NEFT details, FIR/MLC for accidents |
| 5. Deficiency loop | Processor | One letter listing every missing item, then reminders. The file stays open; the clock keeps running |
| 6. Medical adjudication | Medical officer (doctor) | Admissibility, need for admission, diagnosis vs treatment, pre-existing disease, waiting periods, exclusions |
| 7. Investigation trigger | Processor / SIU | Field investigation above an agreed amount or on suspicion |
| 8. Billing calculation | Processor | Non-payables, room-rent cap, proportionate deduction, sub-limits, co-pay, sum-insured ceiling |
| 9. Recommend and sanction | TPA recommends, insurer sanctions | Rejections (full or partial) go to the Claims Review Committee with a clause citation |
| 10. Payment and letter | Insurer / TPA | NEFT, settlement letter with an itemised deduction table and reasons |

Rules that shape the UI:

1. Settle within 15 days of claim submission; delay interest at bank rate + 2% from the intimation date.
2. No claim may be rejected or closed for want of documents.
3. Repudiation only with Claims Review Committee approval; any rejection must cite the clause.
4. KYC required for payouts of ₹1 lakh or more.
5. Investigation mandatory above an amount set in the insurer–TPA agreement (CAG examples: ₹1 lakh to ₹1.5 lakh).

Not sourced, so treated as assumptions: claims per officer per day, specific approval limits per role, how work is allocated (Medi Assist advertises system "Smart Work Allocation", which points to push allocation).

### 2.2 An officer's day, and where the planned app fits

| Time of day | What the officer does | Planned app support | Verdict |
|---|---|---|---|
| Start of shift | Opens the queue, sees what is ageing, what came back with documents, what was reassigned | Queue sorted by status and age | Partial: no "my claims", no "documents received" signal, no SLA due date |
| Picking work | Takes the oldest claim in their scope, or the one assigned to them | Not specified | Gap: needs assignment and "pick next" |
| Open a claim | Reads the claim summary, checks which documents are present | Claim view with pages and classification | Partial: no completeness checklist by claim type |
| Verify identity | Compares the name, age and gender on the ID card, bill and discharge summary with the policy record | `name_age_mismatch` signal only when there is a conflict | Gap: no side-by-side identity panel; the officer cannot see that the check was done |
| Read the medical story | Discharge summary vs bill: was admission needed, does the treatment match the diagnosis | Fields linked to pages | Partial: diagnosis and procedure are shown, but there is no discharge-summary view next to the bill |
| Bill vs policy | Line by line: non-payables, room cap, proportionate deduction, sub-limit, co-pay | Line table with payable, reason, clause | Good: this is the strongest part of the design |
| Fraud | Duplicates, dates, totals, identity | Signals with evidence | Good, if evidence links to pages (section 3.3.6) |
| Decide | Approve, partial, reject (via committee), or hold for documents | Approve or override with reason | Partial: no "raise query to member/hospital", no referral, no sign-off for rejections |
| Deficiency letter | One letter listing every missing document | None | Gap |
| Handoff | To medical officer, SIU, or team lead for high value or rejection | None | Gap |
| After deciding | Confirm the decision reached the core system | Core push exists in code; handler not registered | Gap: `core.push` and `core.reconcile` handlers are not registered in `src/lib/pipeline/index.ts`; the UI must show "sent / waiting for core / confirmed" |
| End of day | Team lead checks ageing and output | Metrics page | Partial: needs ageing buckets against the 15-day limit, not only medians |

### 2.3 Where the flow would force unnatural steps, and the fix

1. **One decision button for everything.** An officer who finds a missing discharge summary today would have to "override to query" with a reason. Fix: a separate "Raise query" action that builds a deficiency letter from a checklist and moves the claim to "Awaiting documents".
2. **Override is claim-level only.** `OfficerAction` stores from/to decision and from/to paise. Officers think in lines ("line 7 is a consumable, not a non-payable"). Typing a new claim total and a free-text reason is error-prone and loses which line changed. Fix in two steps: (a) v1 keeps claim-level override but the dialog lets the officer tick the lines they disagree with, stored in `OfficerAction.details`; (b) v2 lets the officer correct a fact (a date, a line category) and re-run the deterministic engine, producing a new `Adjudication` version with a visible diff. Step (b) is the strongest trust story because the officer never types a rupee amount; the rules still compute it.
3. **The copilot's `query` lands in the same list as clean claims.** Fix: queue tabs separate "Needs review" (copilot query, high fraud, failed pages) from "Ready" (clean proposals).
4. **Rejections can be finalised by one officer.** Not allowed by IRDAI for repudiation. Fix: a reject (or an override to reject) by an officer becomes "Rejection pending sign-off" and needs a team lead's second action. The pilot has no committee, so the team lead stands in, and the UI labels it "Claims Review Committee sign-off (pilot: team lead)".
5. **Failed pages silently reduce the bill.** A page that fails four times is marked failed and the claim proceeds. If it was a bill page, its lines are missing from the total. Fix: a blocking banner and a mandatory acknowledgement before approve (section 3.3).
6. **Turnaround starts at `receivedAt` only.** Regulation counts from submission (fine) and interest from intimation (not captured). Fix: optional `intimatedAt` on the claim; SLA due = `receivedAt` + 15 days; ageing buckets in the queue and metrics.
7. **Automation bias.** The rollout plan worries about officers rubber-stamping. Hiding the proposal is unnatural. Fix: "Approve" is a single click for clean claims, but every item that needs a human look (low-confidence or handwritten page, failed page, line decided by `extraction_category` or `clause_reasoning`, any fraud signal) appears in a short "Check before approving" list, and approve stays disabled until each is opened or ticked. Clean claims have an empty list, so they stay one click.
8. **Planted test claims (rollout section 8)** must look exactly like real ones in the officer UI. Only the team lead's metrics page reveals which were planted and whether they were caught.

### 2.4 Research sources

1. IRDAI policyholder-protection master circular, 5 Sep 2024: https://www.caalley.com/irdai_mc/MC_Protection_of_Policyholders_interests_2024.pdf
2. IRDAI Master Circular on Health Insurance Business, 29 May 2024: https://actuariesindia.org/sites/default/files/inline-files/5.%20Master%20Circular%20on%20Health%20Insurance%20Business%202024.pdf
3. Turnaround comparison table (Tuli & Co, Legal500): https://www.legal500.com/intelligence/india/insurance/irdai's-update-on-turnaround-times-for-insurance-companies
4. CAG Report No. 1 of 2022, TPAs in public sector insurers: https://cag.gov.in/webroot/uploads/download_audit_report/2022/Report%20No.%201%20of%202022_TPA_English_PDF-A-062ed04af719210.03574372.pdf
5. Paramount TPA common document deficiencies: https://www.paramounttpa.com/Home/images/Download/Common%20Document%20Deficiencies.pdf
6. Medi Assist MAtrix (allocation, quality monitoring): https://mediassist.in/products/matrix/

---

## 3. Workbench screen spec

### 3.0 Shared frame

- **Routes (App Router):**

| Route | Who | Purpose |
|---|---|---|
| `/` | Everyone | Overview for visitors; signed-in users are redirected to `/claims` |
| `/sign-in`, `/invite/[token]` | Public | Sign in; accept an invite and set a password |
| `/claims` | Officer, lead, admin | Queue |
| `/claims/new` | Officer, lead | Register a claim and upload files |
| `/claims/[id]` | Officer, lead, admin | Claim view. Deep links: `?page=<pageId>`, `?field=<name>`, `?line=<position>`, `?tab=lines\|fraud\|identity\|history\|chat` |
| `/metrics` | Lead, admin (officers see their own row only) | Turnaround and override metrics |
| `/audit` | Lead, admin | Global audit log |
| `/admin/users` | Admin | Add, invite, deactivate officers; set roles and limits |
| `/account` | Everyone | Profile, password, preferences |

- **Layout:** route group `src/app/(app)/layout.tsx` with a slim top bar (product name, Queue, Metrics, Audit by role, search box for claim id, user menu). No sidebar: officers need the width for the document. The layout does the session check through the data access layer (see section 5).
- **shadcn components to install** (base-nova, Base UI): `badge`, `button`, `card`, `table` (present), plus `tabs`, `dialog`, `alert-dialog`, `sheet`, `popover`, `tooltip`, `hover-card`, `dropdown-menu`, `select`, `radio-group`, `checkbox`, `textarea`, `input`, `label`, `field`, `separator`, `scroll-area`, `resizable`, `skeleton`, `progress`, `sonner` (toasts), `command` (claim search and shortcut palette), `kbd`, `empty`, `alert`, `avatar`, `toggle-group`, `chart`.
- **Number formatting:** all money through `formatInr` (`en-IN`, ₹1,23,456). Add `tabular-nums` on every money and date cell. Dates as `14 Dec 2026` (no ambiguous 12/11). Length of stay always shown with dates ("12 to 16 Dec 2026, 4 nights").
- **Status is always visible:** every claim, everywhere, shows one status chip from this fixed set:

| Chip | Source | Tone |
|---|---|---|
| Queued | `Claim.status = queued` | neutral |
| Reading pages 7 of 12 | `status = processing`, `stage`, `progress` | neutral with progress bar |
| Ready for review | `ready`, decision ≠ query, no high fraud | primary outline |
| Needs review | `ready`, decision = query or high fraud or failed page | warning |
| Awaiting documents | officer raised a query | warning outline |
| Rejection pending sign-off | officer chose reject; no lead sign-off yet | destructive outline |
| Decided, sending to core | officer decided; `CoreSubmission.status = pending` | neutral |
| Core busy, retrying (attempt 2) | push job retrying | warning outline |
| Confirmed by core, ref 123456 | `CoreSubmission.reconciledAt` set | success |
| Core mismatch | reconcile payable ≠ ours | destructive |
| Failed: <first error line> | `status = failed`, `Claim.error` | destructive |

### 3.1 Queue (`/claims`)

**Purpose:** let an officer start the next right claim within 5 seconds of opening the app.

**Top row:** title "Claims", counts per tab, a primary button **Pick next claim** (shortcut `N`), and **Register claim** (secondary, links to `/claims/new`).

**Tabs** (each a URL search param, so a lead can share a view):

1. **My claims**: assigned to me, not decided. Default for officers.
2. **Unassigned**: ready, nobody assigned.
3. **Needs review**: copilot query, high fraud signal, failed page, low-confidence pages. Default for leads.
4. **Awaiting documents**: officer raised a query; shows days since letter and reminder due.
5. **Sign-off**: rejections pending a lead (visible to leads; officers see their own).
6. **Processing**: queued or reading, with progress.
7. **Decided**: today by default, with core status.
8. **Fast lane** (hidden until the pilot's week 9 flag is on).

**Columns** (dense table, 40 px rows, sticky header):

| Column | Content | Source |
|---|---|---|
| Claim | `externalId`, mono | `Claim.externalId` |
| Patient | name, age, gender | `Claim.fields.patient_name`, `Claim.member` |
| Plan | Smart / Family / Senior, sum insured on hover | `Claim.member.plan` |
| Hospital | short name, network badge | `ExtractedField hospital`, `Claim.network` |
| Billed | ₹ | `Claim.totalBilledPaise` |
| Proposed | decision chip + payable ₹ | `Claim.decision`, `Claim.payablePaise` |
| Flags | icons per fraud type, count of pages needing a look | `Claim.fraudFlags`, page confidence |
| Age | "Day 6 of 15" with a bar; amber from day 10, red from day 13 | `receivedAt` (and `intimatedAt` when present) |
| Status | chip (3.0) | derived |
| Assignee | avatar + name, or "Unassigned" | `Claim.assignedToId` (new) |

**Sort:** default "SLA due, oldest first". Other sorts: billed amount, received, last activity. Secondary sort always by `receivedAt`.

**Filters** (a single row of dropdowns, values in the URL): status, proposed decision, fraud type, plan, assignee, network, "has handwritten or Hindi pages", "billed ≥ ₹1 lakh" (KYC needed).

**Assignment model (pilot):** pull with soft locks.
- **Pick next claim** assigns the oldest ready, unassigned claim within the officer's scope to them and opens it. One atomic `updateMany ... where assignedToId is null` so two officers never get the same claim.
- Opening an unassigned claim from the list offers "Assign to me" in the claim header; the claim is readable without assigning.
- Opening a claim assigned to someone else shows "Asha Rao is working on this (since 10:42)". Read-only for officers; leads get "Reassign".
- Leads can multi-select rows and "Assign to…" (dropdown of active officers).
- Assignment changes write `AuditEvent claim.assigned`.

**Row interactions:** whole row is a link to `/claims/[id]`. Processing rows open read-only (pages stream in as they finish). Failed rows show the error inline and, for leads and admins, a "Retry" action that re-enqueues the dead job.

**Keyboard:** `J`/`K` move, `Enter` open, `N` pick next, `/` focus search, `F` open filters, `1`–`7` switch tabs, `A` assign to me, `?` shortcut sheet. Focus ring uses `--ring`.

**States:**
- Loading: 8 skeleton rows with the real column widths (no spinner).
- Empty, My claims: "Nothing assigned to you. Pick the next claim to start, or check Needs review." with the Pick next button.
- Empty, Unassigned: "Every ready claim has an owner. New claims appear here when their pages have been read, usually within 10 minutes of upload."
- Empty, filtered: "No claims match these filters." + "Clear filters".
- Error: inline alert "Couldn't load claims: <reason>. Your filters are kept." + Retry. Never a blank page.
- Pick next with nothing available: toast "No unassigned claims ready. 3 are still being read."

**Freshness:** the queue refetches every 30 s while visible (`router.refresh()` on an interval, paused when the tab is hidden) and shows "Updated 12 s ago". No websockets needed on Vercel.

### 3.2 Register a claim (`/claims/new`)

Brief M2 requires multi-file upload, and `/api/eval/claims` is the only intake today. Officers also need it during the pilot.

- Fields: claim id (required, unique), policy number (required; validated against the core on submit, showing member name and plan before files upload so a typo is caught early), claim type (inpatient default; list comes from the rulesets), network hospital (yes/no), intimation date (optional).
- Drop zone for PDFs and photos, many at once; each file shows name, size, upload progress, and a remove button. Accept PDF, JPEG, PNG, WebP; reject others with the reason.
- Submit creates the claim and redirects to `/claims/[id]`, which shows live processing: "Reading pages: 4 of 11 done. Page 6 retrying (attempt 2)."
- File bytes go to a route handler in `bom1` and into Postgres, never to a third-party upload service, to keep data in India. Note the Vercel function request body limit (4.5 MB); larger sets must upload one file per request.

### 3.3 Claim view (`/claims/[id]`)

**Layout:** three resizable panes (`resizable`), saved per user.

```
┌ Header: CLM014 · Sunita Devi, 63 F · Senior, SI ₹5,00,000 · City Care Hospital (network) · 12–16 Dec 2026, 4 nights · Day 3 of 15 · Asha Rao ┐
├──────────┬──────────────────────────────────┬──────────────────────────────────────────┤
│ Pages    │ Page viewer                      │ Tabs: Summary | Lines | Fraud | Identity  │
│ rail     │ (selected page, highlights)      │       | History | Ask                     │
│ 112 px   │ flexible                         │ 520 px default                            │
│          │                                  ├──────────────────────────────────────────┤
│          │                                  │ Decision bar (sticky)                     │
└──────────┴──────────────────────────────────┴──────────────────────────────────────────┘
```

Below 1280 px wide, the rail collapses to a page dropdown above the viewer. The tool is desktop-first; phones are out of scope.

**Header:** claim id, patient (name, age at admission, gender), plan and sum insured, hospital and network badge, admission to discharge with nights, SLA chip, assignee or "Assign to me", status chip, prev/next claim in the current queue tab (`[` and `]` are taken by pages, so use `Shift+J` / `Shift+K`).

#### 3.3.1 Page rail

- Pages grouped by document (filename, mono, truncated), in upload order.
- Each thumbnail: page image at 96 px wide, doc type label under it (Bill, Discharge, Prescription, ID, Lab, Other), and markers: confidence band dot (section 3.6), "Handwritten", "Hindi" (`Page.language`), "Failed" (red outline with the reason on hover), "Duplicate of p.3" (from the low-severity duplicate signal).
- A **document checklist** above the rail: required doc types for the claim type with ticks: Bill ✓ (2 pages), Discharge summary ✓, ID ✓, Prescription missing. Missing items feed the query dialog. Required types per claim type are configuration next to the rulesets, not hard-coded in the UI.
- Click or `[` / `]` to change page.

#### 3.3.2 Page viewer

- Shows the selected page. Photos are served as the same EXIF-rotated JPEG the model saw (`prepareImage` in `src/lib/extraction/image.ts`), so coordinates line up. PDFs are served as the single page (`pdfSinglePage` in `src/lib/files.ts`) and rendered in the browser with `pdfjs-dist`, loaded with `dynamic import` only on this route. This avoids native canvas on Vercel and keeps all storage in Postgres. Server-side rendering to images (pdfjs-dist + `@napi-rs/canvas`) is the alternative if the browser bundle becomes a problem.
- Toolbar: zoom out / in / fit width / fit page (`-`, `+`, `0`), rotate 90° (`R`), open original file in a new tab, page "3 of 12".
- **Highlights:** one relative wrapper holding the page image plus absolutely positioned boxes at percent coordinates (bbox stored as 0–1 fractions). Zoom changes only the wrapper width; rotate transforms the wrapper so boxes turn with the page.
  - Selected field or line: 2 px `--primary` outline, 12% `--primary` fill, label tag above the box ("Admission date").
  - Hovering a box shows a tooltip with the field name and value; clicking it selects the field in the right pane.
  - **When no bbox exists (today, for every field):** no box is drawn. A slim bar at the top of the viewer reads: "Admission date read from this page: `12/12/2026`. Exact location not marked." with the value in mono so the officer can scan for it. When `sourceText` exists, show it in quotes in that bar.
- Highlight boxes are buttons with accessible names ("Admission date, 12 Dec 2026"); page changes announce through a polite live region ("Bill, page 2 of 3"); scrolling is instant under reduced motion.

#### 3.3.3 Summary tab (default)

Order matters: the officer reads top-down and is ready to decide by the bottom.

1. **"Check before approving" list** (only when non-empty). One row per item, each a link that opens the relevant page or line and ticks itself when opened:
   - Page 4 could not be read (timeout after 4 attempts). Its lines are not in the bill.
   - Page 2 is handwritten. Check the amounts by eye.
   - Page 6 read with low confidence.
   - Line 9 "Patient care kit" was marked non-payable by the reading model; it is not on the policy's non-payable list.
   - Fraud: bill total does not match its lines.
2. **Proposal card:** "Copilot proposes **Partial: ₹24,000 of ₹41,500**", with a one-sentence plain explanation built from `Adjudication.citations.reasons` (section 4.4), e.g. "Cataract sub-limit ₹30,000 (clause 4.3), then 20% co-pay for the Senior plan (clause 6.1)."
3. **Payable waterfall** (the trust device; see 3.3.4).
4. **Key facts**, each a `SourcedValue` (section 3.7): patient name, admission date, discharge date, diagnosis, procedure, hospital, bill number, room type and rate per day. Each row: label, value, page chip ("Bill p.2"), confidence band if not high. Click opens the page.
5. **Policy snapshot** from the core: plan, sum insured, first policy start, days since start at admission (relevant to 3.1 and 3.2 waiting periods), co-pay rule that applies.

#### 3.3.4 Payable waterfall

A vertical list that always sums exactly to the payable, in integer paise. The amounts below are illustrative, not from a gold claim:

| Row | Amount | Clause | Opens |
|---|---|---|---|
| Billed (sum of 14 lines across 2 bills) | ₹41,500 | | Lines tab, all lines |
| Duplicate bill page removed | −₹0 (counted once) | | Lines with `billing_rule` duplicate reason |
| Non-payable items (3 lines) | −₹1,200 | 5.1 | Those 3 lines |
| Room rent above ₹5,000/day (4 days) | −₹4,000 | 4.1 | Room lines |
| Proportionate deduction on doctor, nursing, OT (4 lines) | −₹2,300 | 4.2 | Those lines |
| Cataract sub-limit | −₹4,000 | 4.3 | Step |
| Co-pay 20% | −₹6,000 | 6.1 | Step |
| **Payable** | **₹24,000** | | |

- Line-level groups are computed by grouping `Adjudication.lines` by clause; claim-level rows come straight from `Adjudication.steps` (label, `deltaPaise`, `runningPaise`, clauses).
- A guard in the UI checks billed − Σ deductions = payable. If it ever fails, the waterfall shows "These rows do not add up; report this claim" instead of hiding the gap. This is a test of the system, not a decoration.
- Each clause chip opens a popover with the plan name, clause number and the verbatim clause text from `citations`. Where the clause-reasoning model decided applicability, the popover also shows its quote, marked "Quoted by the model, checked word for word against the policy wording".
- Footer: "Computed by rules engine 1.0.0, ruleset 2026-12-22.1 at 14:02 on 16 Dec. The same inputs always give the same result." Link: "Earlier versions (2)" opens History.

#### 3.3.5 Lines tab

Table, one row per `LineItem`, grouped by bill page with a subtotal per bill and the printed total next to it (mismatch in destructive text).

| Column | Content |
|---|---|
| # | position |
| Description | as printed; category as a small muted label (Room rent, Pharmacy, …) |
| Qty × rate | when present |
| Billed | ₹, tabular |
| Payable | ₹, tabular; muted when equal to billed, bold when reduced, "₹0" in destructive tone when removed |
| Cut | billed − payable, blank when 0 |
| Reason | the engine's reason sentence, e.g. "Room rent capped at ₹5,000/day × 4 days" |
| Clause | chips (4.1, 4.2), popover with text |
| Decided by | icon + tooltip: rule, reading model's category (confirm), policy interpretation (quote verified), billing arithmetic |
| Page | chip "p.2"; click selects the page and the line's box |

- `decidedBy` is not stored on `LineItem` today; it is inside `Adjudication.lines` JSON (`EngineLineDecision`). Read it from there by position.
- Filters above the table: "Only lines with a cut", "Only lines that need a look" (`extraction_category`, `clause_reasoning`, lines on low-confidence pages).
- Keyboard: `J`/`K` move between lines, `Enter` opens the line's page, `X` marks the line as "I disagree" (feeds the override dialog).

#### 3.3.6 Fraud tab

- One card per `FraudSignal`, high severity first. Card: plain message (already written by `checks.ts`, e.g. "Bill total does not match its line items (clause 7.4)"), severity label ("Sends claim to review" for high, "For information" for low), and an evidence block.
- Evidence rendering: `evidence` JSON differs per check (`pageId`, `pageIds`, `pages[].pageId`, `names[].pageId`, other claim's `externalId`). One renderer walks the object, turns every page id into a page chip and every claim id into a link to that claim, and formats `*Paise` keys with `formatInr`. Known shapes get a purpose-built layout:
  - Total mismatch: "Printed ₹97,250 vs lines ₹57,250, difference ₹40,000" with both bill pages side by side.
  - Name/age/gender mismatch: a table of name per page plus the member record.
  - Dates: a mini timeline of admission, discharge and bill dates per page.
  - Cross-claim duplicate: "Same hospital and bill number as CLM033 (decided 2 Dec, paid ₹18,400)" with link.
- Actions per signal: "Confirmed: refer to SIU" (writes `OfficerAction action=refer_siu`), "Not fraud: explain" (requires a reason; this is the false-alarm feedback the rollout plan needs).
- Empty: "No fraud or quality signals. Checked: duplicate bills (this claim and others), impossible dates, totals against lines, name, age and gender across documents."

That empty-state sentence matters: it tells the officer the checks ran, not that nothing was looked at.

#### 3.3.7 Identity tab

A comparison grid so identity verification is visible work, not an absent signal:

| Source | Name | Age | Gender | Policy no. |
|---|---|---|---|---|
| Core member record | Sunita Devi | DOB 3 Jan 1963 (63 at admission) | F | STH2400074 |
| ID card, p.1 | SUNITA DEVI | | F | |
| Bill, p.2 | Smt. Sunita Devi | 63 | F | STH2400074 |
| Discharge, p.4 | Sunita D. | 62 | F | |

- Each cell compares to the member record with the same tolerance rules as `checks.ts` (honorifics, initials, age ±1): match tick, or mismatch in destructive text. Data: `Claim.member` and each page's `extraction.patient_*`.
- KYC note when payable ≥ ₹1 lakh: "Payout is ₹1 lakh or more: KYC documents are required." If no `id` page exists, this becomes a "Check before approving" item.

#### 3.3.8 History tab (audit timeline)

- Vertical timeline from `AuditEvent` + `OfficerAction` + `CoreSubmission`, newest first, grouped by day.
- Each row: time, actor (System, Reading model, Core system, or officer name from `officer:<id>`), a one-line human sentence per event type, and an expandable "Details" with the payload as a key/value list (not raw JSON).
- Event sentences: `claim.received` "Claim received with 5 files"; `claim.files_ingested` "Split into 12 pages"; `page.extract_failed` "Page 4 could not be read: <error>"; `core.policy_fetched` "Policy STH2400074 fetched from core"; `claim.adjudicated` "Adjudicated: Partial ₹24,000 (ruleset 2026-12-22.1)"; `officer.override` "Asha Rao changed Partial ₹24,000 → Approve ₹25,200. Reason: Extraction wrong. 'Line 9 is a consumable, confirmed with hospital'"; `core.submitted`, `core.reconciled`, `core.mismatch`.
- Adjudication versions: each `Adjudication` row is a timeline entry with "Compare with previous", which shows changed decision, payable and lines.
- Filter chips: All, Officer actions, System, Core.

#### 3.3.9 Ask tab (bonus: chat grounded on this claim)

- A chat panel whose context is this claim's page extractions, the policy wording for its plan, the adjudication result and fraud signals. Nothing from other claims.
- Every answer must cite page chips (p.2) or clause chips (4.1); an answer without a citation shows "No source found in this claim's documents" instead of free text.
- Fixed banner: "Answers help you read the file. They do not change the payable or the decision."
- Suggested prompts: "Why was the room rent cut?", "What does the discharge summary say about the cause of admission?", "Is anything on page 6 hard to read?"
- Each question and answer writes an `LlmCall` (step `officer_chat`) and an `AuditEvent` so cost and usage are tracked.

#### 3.3.10 Decision bar (sticky at the bottom of the right pane)

```
Proposed: Partial · ₹24,000 of ₹41,500        [Approve ₹24,000]  [Change…]  [Raise query]  [⋯ Refer]
2 items to check before approving
```

- **Approve ₹24,000** (primary, `A` then `Cmd/Ctrl+Enter` in a small confirm popover showing the exact amount and decision). Disabled with the reason when "Check before approving" has open items: "Open the 2 items above first."
- **Change…** (`O`) opens the override dialog:
  1. Decision: radio Approve / Partial / Reject / Query.
  2. Payable: ₹ input with en-IN grouping as you type; validated ≤ billed and ≤ remaining sum insured; Reject forces ₹0; Approve pre-fills billed minus non-payables.
  3. Difference line: "Copilot ₹24,000 → You ₹25,200 (+₹1,200)".
  4. Reason category (required, from the rollout plan): Extraction wrong · Rule wrong · Rule missing · Policy interpretation wrong · Fraud signal wrong · Other.
  5. Lines you disagree with: checkboxes, pre-ticked from `X` marks in the Lines tab.
  6. Note (required, at least 10 characters): placeholder "What did you see that the copilot missed? This goes into the core system's remarks."
  7. Button "Save decision". Reject from an officer reads "Send for rejection sign-off".
- **Raise query** (`Q`) opens the deficiency letter dialog: recipient (member / hospital), checklist pre-ticked from the document checklist and failed pages (Discharge summary missing; Page 4 illegible, please resend; KYC for payout ≥ ₹1 lakh; Indoor case papers; Other: free text), a live letter preview with all items in one list, and "Raise query". Result: claim moves to Awaiting documents, reminder due in 3 days. The pilot does not send email: the letter is copied or downloaded as text/PDF and sent through Starr's existing channel. Whether a query is also pushed to the core as `query` is a discovery question.
- **Refer** menu: Medical officer review, SIU investigation, Team lead (high value). Each requires a one-line reason, keeps the claim assigned, and adds a "Referred to SIU" chip.
- **After saving:** toast "Decision saved. Sending to core in 10 s. Undo." The push job is enqueued with `runAfter = now + 10 s`, so Undo just cancels the queued job and records `officer.undo`. Then the bar shows the core status chip live ("Sending to core", "Core busy, retrying (attempt 2)", "Confirmed by core, ref 123456"). The bar offers "Next claim" (`N`).
- **Approval limits:** an officer's decision above their `approvalLimitPaise` becomes "Pending lead approval" (same mechanism as rejection sign-off). Default limit is a pilot setting; the real figure is a discovery question.

#### 3.3.11 Claim view states

- **Processing:** header and rail render; thumbnails appear as each page finishes; right pane shows "Reading pages: 7 of 12. The proposal appears when all pages are read (about 2 minutes left)." Decision bar hidden.
- **Failed claim:** destructive alert with stage and first error line, "What this means: the claim stopped at <stage>. Pages already read are shown." Lead/admin: "Retry from <stage>".
- **Some pages failed:** a warning banner above the tabs on every tab: "1 of 12 pages could not be read. Amounts exclude it. Open page 4 to check it by eye." Always in "Check before approving".
- **Claim decided:** decision bar becomes read-only with who decided, when, and core status; leads see "Reopen" (writes an audit event, allowed only before core confirmation).
- **Not found / no access:** "Claim CLM999 not found. It may have been registered under another id." with search.
- **Loading:** skeletons per pane, not one spinner.

### 3.4 Metrics (`/metrics`)

Audience: team lead and head of claims. Range selector: Today, 7 days, 30 days, custom; filter by officer and plan.

**Row 1, tiles** (each with "How this is calculated" in a popover, and a click-through to the list of claims behind the number):

1. Decided: count, and change vs previous period.
2. Turnaround, median and p90: received → decision confirmed by core. Shown in hours.
3. Within the 15-day limit: share, plus count over the limit (destructive when > 0).
4. Officer handling time, median: first opened → decision saved.
5. Override rate: decisions where decision or amount differs from the copilot / all decisions.
6. Cost per claim: ₹ from `LlmCall.costUsd` (converted at a configured rate, the rate shown).

**Row 2:**
- **Ageing buckets of open claims** (bar): 0–3, 4–7, 8–11, 12–15, over 15 days. Clicking a bar opens the queue filtered to it.
- **Time per stage** (stacked bar per day): waiting for pages to be read (received → ready), waiting for an officer (ready → first opened), officer handling (first opened → decided), core (decided → confirmed).

**Row 3:**
- **Copilot vs officer:** agreement rate on decision; payable exact-match rate; mean and p95 payable difference in ₹ and % of billed.
- **Override reasons** (horizontal bar by category), each bar linking to those claims; this drives the weekly review.
- **Per-officer table** (lead only): decided, median handling time, override rate, planted test claims caught / seeded. Officers on `/metrics` see only their own row, without the planted-claim column.

Timestamps: received (`Claim.receivedAt`), ready (`readyAt`), first opened (new `claim.opened` audit event, first per claim), decided (`decidedAt`), confirmed (`CoreSubmission.reconciledAt`). Shadow-mode comparison (weeks 1–4) needs the officer's decision imported from the core; that is out of scope for these screens and should be stated on the page as "Shadow comparison: not available yet".

Empty: "No decisions in this period yet. Metrics fill in as officers decide claims." Charts use `chart-1` for the copilot or main series and the neutral `chart-5` for comparison; no rainbow palettes.

### 3.5 Audit log (`/audit`)

Lead and admin. Table of `AuditEvent` across claims: time, actor, event (human sentence), claim link, details popover. Filters: actor, type, date range, claim id. CSV export of the filtered set, itself audited. Read-only; no edit or delete exists anywhere in the UI.

### 3.6 Confidence display

- Today there is only page-level confidence (the model's own estimate, 0–1, per `prompt.ts`). Field confidence is a copy of it. Do not present it as field accuracy.
- Three bands with an icon and a word, never colour alone, never a raw percentage as the primary display:
  - **High** (≥ 0.90): no marker. Quiet by default.
  - **Check** (0.70–0.89): amber dot + "Check".
  - **Low** (< 0.70): destructive outline dot + "Low".
- Tooltip: "Reading confidence 0.82: the model's own estimate for this whole page. Not a measured accuracy." Thresholds are configuration, to be reset from shadow-mode data as the rollout plan says.
- Handwritten and Hindi pages are always at least "Check", whatever the score.
- Rule-based checks outrank confidence: if a bill's lines do not add up to its printed total, the page is shown as "Check" even at 0.97.

### 3.7 Making every number traceable

A single component, `SourcedValue` (and `SourcedAmount` for money), is the only way a fact or amount is rendered in the claim view. It takes the value plus a source: `{ pageId }`, `{ lineIds }`, `{ clause }`, `{ step }`, or `{ member: true }` (core record). It renders the value with a subtle dotted underline, and on click or `Enter`:
- page source: selects the page and its box;
- lines: switches to the Lines tab filtered to them;
- clause: popover with verbatim text;
- step: popover with the computation ("₹30,000 × 20% = ₹6,000, rounded half-up to the rupee");
- member: popover "From Starr's core system, GetPolicy at 14:01".

A value with no source renders with a muted "No source" label, so missing provenance is visible rather than hidden. A lint rule or code review check should reject `formatInr` calls inside `src/components/claim` outside these components.

### 3.8 Keyboard shortcuts (complete list)

| Scope | Keys | Action |
|---|---|---|
| Global | `?` | Shortcut sheet |
| Global | `Cmd/Ctrl+K` | Command palette: go to claim id, pick next, switch tab |
| Global | `G` then `Q` / `M` | Go to queue / metrics |
| Queue | `J` / `K`, `Enter` | Move, open |
| Queue | `N` | Pick next claim |
| Queue | `A` | Assign selected to me |
| Queue | `/`, `F`, `1`–`7` | Search, filters, tabs |
| Claim | `[` / `]` | Previous / next page |
| Claim | `-` / `+` / `0`, `R` | Zoom, fit, rotate |
| Claim | `Alt+1`…`Alt+6` | Summary, Lines, Fraud, Identity, History, Ask |
| Claim | `J` / `K`, `Enter` | Move through fields or lines in the active tab, open source |
| Claim | `X` | Mark line "I disagree" |
| Claim | `A`, then `Cmd/Ctrl+Enter` | Approve proposal (two keys, never one) |
| Claim | `O`, `Q` | Change decision, raise query |
| Claim | `Shift+J` / `Shift+K` | Next / previous claim in the queue tab |
| Claim | `N` | Next claim (after deciding) |
| Dialogs | `Esc`, `Cmd/Ctrl+Enter` | Close, submit |

Shortcuts are off inside text inputs, listed in tooltips (`kbd`), and can be turned off in `/account`.

---

## 4. Tips and directions copy

Tone from `ctx/design.md`: plain and specific. Name the rule, the amount and the clause.

### 4.1 First run (once per user, stored on the user record, dismissible, re-openable from the user menu "Show the tour again")

Three popovers anchored to real UI, on the first claim the officer opens:

1. On the waterfall: "**Start here.** This is how the copilot got from the bill to the payable. Every row adds up, and every row opens the lines and the clause behind it."
2. On a page chip: "**Every value has a page.** Click any date, name or amount to open the page it was read from."
3. On the decision bar: "**You decide.** Approve the proposal, change it with a reason, or raise a query for missing documents. Nothing reaches the core system until you act."

On the queue, first visit: a one-line callout above the table: "Pick next claim gives you the oldest ready claim in your queue. Press ? for keyboard shortcuts." with a dismiss button.

### 4.2 Inline help (info icon popovers, one sentence each)

- Proposed decision: "The copilot's suggestion. Approve means pay in full (small non-payables under 5% of the bill allowed), Partial means pay less than billed, Reject means nothing is payable, Query means the copilot needs you to look."
- Room rent cap: "Room rent above the plan's limit is paid at the limit. Related charges (doctor, nursing, OT) are paid in the same proportion. Medicines, implants and tests are not reduced."
- Co-pay: "The share the member pays. Applied last, after every other deduction."
- Decided by "Reading model's category": "The model reading the bill labelled this line non-payable, but it is not on the policy's list. Confirm it."
- Decided by "Policy interpretation": "The model was asked whether the clause applies and quoted the wording. The quote was checked word for word against the policy. The rules engine, not the model, applied the amount."
- Reading confidence: see 3.6.
- SLA chip: "IRDAI requires reimbursement claims to be settled within 15 days of submission. Day 6 of 15."
- Rejection sign-off: "Rejections need Claims Review Committee approval. In the pilot, a team lead signs off."

### 4.3 Empty states

Listed with each screen (3.1, 3.3.6, 3.4). Rule for all: say what was checked or what will appear, and the one action available.

### 4.4 Explaining automated decisions in plain language

Build the proposal sentence from the decision plus the top reasons, in this order: blocking problem, then amount changes, then confirmation.

| Case | Sentence |
|---|---|
| Approve, clean | "Pay in full: ₹41,500. Every line is payable under the Senior plan." |
| Approve with small non-payables | "Pay ₹40,900 of ₹41,500. Removed ₹600 of non-payable items (clause 5.1), under 5% of the bill." |
| Partial | "Pay ₹24,000 of ₹41,500. Room rent above ₹5,000/day was capped (4.1) and related charges reduced in proportion (4.2); then the cataract sub-limit (4.3) and 20% co-pay (6.1) applied." |
| Reject, waiting period | "Nothing payable. Kidney stone treatment has a 24-month waiting period (3.2); the policy started 14 months before admission." |
| Query, fraud | "Needs your review. The bill total (₹97,250) does not match its lines (₹57,250) (7.4). The payable shown, ₹43,743, is computed from the lines." (CLM008 in the gold set) |
| Query, guard | "Needs your review. The claim type 'day care' is not configured for this plan, so no amount was computed." |
| Query, failed verification | "Needs your review. The model's reading of clause 5.2 could not be verified against the policy wording, so the rule fell back to the standard list." |

Avoid: "Adjustment applied", "AI recommends", "confidence 97.3%", exclamation marks, and any wording that suggests the copilot decided.

### 4.5 Error copy pattern

"<What failed>: <reason in plain words>. <What is safe or kept>. <One action>." Example: "Couldn't send the decision to the core system: the core is busy. Your decision is saved and will be retried automatically. No need to submit it again."

---

## 5. Account management

Goal: five officers, one team lead, one admin, running on Vercel functions with Postgres in Mumbai; no extra hosted service that would move personal data out of India.

### 5.1 Sign-in

- **Pilot: email + password, invite-only.** No self-registration. Passwords hashed with argon2id (`@node-rs/argon2`, prebuilt binaries, works on Vercel) or bcrypt.
- **Invites without email:** the admin adds a user and gets a one-time invite link (valid 72 hours, single use, token stored hashed). The admin sends it through Starr's own channel. The officer opens `/invite/[token]`, sets a password (minimum 12 characters), and is signed in. No email provider needed, so nothing about officers or claims goes to a third-party mail service. Password reset is the same: the admin issues a new link.
- **Production:** OIDC SSO with Starr's identity provider (a rollout discovery question). The session layer below stays the same; only the sign-in step changes.
- Rate-limit sign-in attempts per email and IP in Postgres (5 failures, then 15 minutes). Audit `auth.signed_in`, `auth.failed`, `auth.signed_out`.

### 5.2 Sessions

- Stateless encrypted cookie with `jose` (the Next 16 auth guide's "stateless sessions" pattern): `httpOnly`, `secure`, `sameSite=lax`, contains user id, role and `sessionVersion`.
- **Absolute lifetime 9 hours** (a shift plus margin). **Idle lock after 30 minutes** without input: a dialog appears at 28 minutes ("You'll be signed out in 2 minutes to protect claim data. Stay signed in?"). Unsaved override text is kept in `sessionStorage` and restored after signing back in, so a long read never loses work.
- `User.sessionVersion` (int) is checked on each request by the data access layer; deactivating a user or resetting a password bumps it, ending their sessions immediately without a session table.
- `src/proxy.ts` (Next 16's renamed middleware) does the optimistic redirect to `/sign-in` for missing cookies. Real checks live in `src/lib/auth/dal.ts` (`verifySession()`, `requireRole()`), called in the `(app)` layout, each page, every route handler and server action, as the Next 16 docs require (proxy alone is not an authorisation boundary).

### 5.3 Roles

| Capability | Officer | Team lead | Admin |
|---|---|---|---|
| See queue, open claims | ✓ | ✓ | ✓ (read-only) |
| Pick next, assign to self | ✓ | ✓ | |
| Approve, override, query, refer | ✓ (up to limit) | ✓ | |
| Sign off rejections and above-limit decisions | | ✓ | |
| Reassign, retry failed claims, reopen | | ✓ | ✓ (retry only) |
| Metrics: own row | ✓ | | |
| Metrics: team, planted-claim results | | ✓ | ✓ |
| Audit log | | ✓ | ✓ |
| Manage users | | | ✓ |

Admin is deliberately not a decision-maker, so the person who manages accounts cannot approve claims (separation of duties). One person can hold lead and admin only through two accounts.

### 5.4 Officer profile (`/account`)

Name, employee id, email (read-only), role (read-only), approval limit (read-only), last sign-in. Editable: password, theme (system/light/dark), table density (comfortable/compact), keyboard shortcuts on/off, "Show the tour again".

### 5.5 Pilot admin: adding the 5 officers (`/admin/users`)

1. Table of users: name, email, role, status (Invited, Active, Deactivated), last active, approval limit.
2. "Add people": a dialog with rows (name, email, employee id, role, approval limit), add up to 10 at once. Saving shows each person's invite link with a Copy button and "Copy all as text" (name + link per line).
3. Row actions: Resend invite (new link, old one void), Change role, Change limit, Deactivate (never delete; audit and decisions refer to the user). Every change is audited.
4. **First admin:** a one-off script `scripts/create-admin.ts` (run by the developer, prints an invite link). It writes to the database, so it should only be run after confirming which database it points at.

### 5.6 Schema for accounts

```prisma
enum Role { officer lead admin }

model User {
  id                 String    @id @default(cuid())
  email              String    @unique
  name               String
  employeeId         String?
  role               Role      @default(officer)
  approvalLimitPaise Int?
  passwordHash       String?
  inviteTokenHash    String?   @unique
  inviteExpiresAt    DateTime?
  active             Boolean   @default(true)
  sessionVersion     Int       @default(0)
  preferences        Json      @default("{}")
  tourSeenAt         DateTime?
  lastSignInAt       DateTime?
  createdAt          DateTime  @default(now())
}
```

`Claim.officerId` already exists; add `assignedToId`/`assignedAt` (section 8) and keep audit actors as `officer:<User.id>`.

---

## 6. Accent colour

### 6.1 What T3 Code uses (sources)

| Context | Token | Value | Source |
|---|---|---|---|
| App, light | `--primary` | `oklch(0.488 0.217 264)` (≈ #1b4ed8) | https://raw.githubusercontent.com/pingdotgg/t3code/main/apps/web/src/index.css (`:root`) |
| App, dark | `--primary` | `oklch(0.571 0.21 264)` (≈ #346bf1) | same file, dark variant |
| App | `--ring` | `var(--primary)` | same file |
| App | `--accent` | neutral hover surface (zinc-100 light; white at 4% dark) | same file |
| Site button hover | | `oklch(0.62 0.2 264)` | https://raw.githubusercontent.com/pingdotgg/t3code/main/apps/docs/theme.css |
| Docs links | `--blume-accent` | `oklch(0.68 0.17 264)` | same file |

Read on 2026-12-23 from the `main` branch. The hex values are conversions, not in the source. T3 Code's brand is a single royal blue at hue 264 with only lightness changing; the rest is neutral greys. The pink often associated with Theo belongs to T3 Chat and is not used here. T3 Code's marketing site also has a retro stylesheet (navy, pink, yellow); those are not the brand accent and are not used.

Contrast (computed): white on `oklch(0.488 0.217 264)` ≈ 6.7:1; white on `oklch(0.571 0.21 264)` ≈ 4.6:1. Both pass WCAG AA for button text.

### 6.2 Proposed tokens for `src/app/globals.css`

One accent (hue 264) plus the existing neutrals. Status colours exist only for decisions and signals, used as text, icons, outlines and small tinted badges, never as large fills or gradients.

```css
:root {
  /* existing neutrals unchanged: background, foreground, card, popover, secondary, muted, border, input */
  --primary: oklch(0.488 0.217 264);
  --primary-foreground: oklch(0.985 0 0);
  --ring: oklch(0.488 0.217 264);

  /* selected row, active field, hover on primary-tinted items */
  --accent: oklch(0.965 0.018 264);
  --accent-foreground: oklch(0.38 0.17 264);

  /* source highlight on the page viewer */
  --highlight: oklch(0.488 0.217 264 / 0.12);
  --highlight-border: oklch(0.488 0.217 264);

  /* decisions and signals */
  --success: oklch(0.52 0.13 150);
  --success-foreground: oklch(0.985 0 0);
  --success-muted: oklch(0.96 0.03 150);
  --warning: oklch(0.56 0.13 65);
  --warning-foreground: oklch(0.985 0 0);
  --warning-muted: oklch(0.96 0.04 85);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.985 0 0);
  --destructive-muted: oklch(0.96 0.025 25);

  /* charts: one hue ramp plus a neutral comparison series */
  --chart-1: oklch(0.488 0.217 264);
  --chart-2: oklch(0.62 0.16 264);
  --chart-3: oklch(0.74 0.11 264);
  --chart-4: oklch(0.85 0.06 264);
  --chart-5: oklch(0.556 0 0);
}

.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0);
  --card-foreground: oklch(0.985 0 0);
  --popover: oklch(0.205 0 0);
  --popover-foreground: oklch(0.985 0 0);
  --secondary: oklch(0.269 0 0);
  --secondary-foreground: oklch(0.985 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);

  --primary: oklch(0.571 0.21 264);
  --primary-foreground: oklch(0.985 0 0);
  --ring: oklch(0.571 0.21 264);

  --accent: oklch(0.27 0.05 264);
  --accent-foreground: oklch(0.86 0.07 264);

  --highlight: oklch(0.62 0.2 264 / 0.22);
  --highlight-border: oklch(0.68 0.17 264);

  --success: oklch(0.72 0.15 150);
  --success-foreground: oklch(0.145 0 0);
  --success-muted: oklch(0.28 0.05 150);
  --warning: oklch(0.79 0.14 75);
  --warning-foreground: oklch(0.145 0 0);
  --warning-muted: oklch(0.29 0.05 75);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.145 0 0);
  --destructive-muted: oklch(0.29 0.06 25);

  --chart-1: oklch(0.571 0.21 264);
  --chart-2: oklch(0.68 0.17 264);
  --chart-3: oklch(0.46 0.15 264);
  --chart-4: oklch(0.36 0.1 264);
  --chart-5: oklch(0.708 0 0);
}
```

Also add to `@theme inline`: `--color-success`, `--color-success-foreground`, `--color-success-muted`, `--color-warning`, `--color-warning-foreground`, `--color-warning-muted`, `--color-destructive-foreground`, `--color-destructive-muted`, `--color-highlight`, `--color-highlight-border`, `--color-chart-1` … `--color-chart-5`. Keep `@custom-variant dark` as is and toggle `.dark` on `<html>` from the user's theme preference.

The status values above are my proposals tuned for AA contrast against the neutrals (success and warning as text on white ≈ 4.5:1 or better at these lightness values); verify with a contrast checker once in the browser, especially warning, which is the closest to the limit.

### 6.3 Mapping to the UI

| Meaning | Token |
|---|---|
| Primary action, focus ring, selected tab, links, source highlight | primary / highlight |
| Selected row, active field | accent |
| Approve, "Confirmed by core", identity match | success |
| Partial | neutral outline badge (partial is routine, not a warning) |
| Query, Needs review, Awaiting documents, "Check" confidence, SLA day 10+ | warning |
| Reject, high fraud, failed page, SLA day 13+, core mismatch | destructive |
| Low-severity signal | muted foreground |

---

## 7. Landing page review (`src/app/page.tsx`)

1. **No way in.** There is no link to the queue or a sign-in button. A juror or officer who lands on `/` has nowhere to go. Fix: a header with "Sign in" (signed out) or redirect signed-in users to `/claims`.
2. **The residency claim is incomplete.** "Files are downloaded, stored in Mumbai" is true for storage, but page reading runs on the Anthropic API outside India (`ctx/stack.md`, `docs/data-residency.md`). A public page should say so in one line ("Documents are stored in Mumbai; page reading currently uses a model hosted outside India, see data residency"), otherwise the walkthrough can catch it.
3. **The headline promise is not yet true.** "Every payable amount, traced to its page and its clause": page links work at page level, but region-level tracing does not exist yet (section 1, item 2). The headline is fine if the claim view delivers page links; avoid adding "highlighted on the page" until B1 ships.
4. **"Only the reading of documents uses a model"** becomes inaccurate once clause reasoning and officer chat are enabled. Suggested: "Models read documents and answer narrow policy questions with a quoted clause. Every rupee is computed by deterministic rules."
5. **Six equal cards dilute the one thing that matters to the jury.** Show one real worked example (a waterfall from a gold claim, e.g. CLM013: billed ₹84,500, cataract sub-limit ₹30,000 (4.3), then 20% co-pay (6.1) = ₹24,000) above the stage cards. It answers "how can an officer trust a number" in one glance.
6. **Minor:** numbered card titles ("1. Ingest") duplicate list semantics; use an `<ol>`. The page has no dark mode because `globals.css` has no `.dark` block. Accent is currently black (`--primary: oklch(0.205 0 0)`), so the page has no brand colour yet.

---

## 8. Backend prerequisites and schema changes

These are not UI work but the UI depends on them. Package 1 owns the schema; B1 is extraction work outside the four UI packages.

| Id | Change | Why | Files |
|---|---|---|---|
| B1 | Ask the vision model for `source_quote` and an approximate `bbox` (0–1 fractions, `[x0, y0, x1, y1]`) per scalar field and per line item; store in `ExtractedField.sourceText/bbox` and `LineItem.bbox`; label boxes "approximate" in the UI. Optional per-field confidence. | Region highlights; field-level confidence | `src/lib/types.ts` (`PageExtractionSchema`), `src/lib/extraction/prompt.ts`, `normalize.ts`, `merge.ts` (`Sourced` gains `quote`, `bbox`), `src/lib/pipeline/process.ts` |
| S1 | `User` model and `Role` enum (5.6) | Accounts | `prisma/schema.prisma` |
| S2 | `Claim.assignedToId`, `Claim.assignedAt`, `Claim.intimatedAt`, `Claim.workflowState` (`none`, `awaiting_documents`, `pending_signoff`, `referred`) | Assignment, SLA, query and sign-off states | `prisma/schema.prisma` |
| S3 | `OfficerAction.reasonCategory String?`, `OfficerAction.details Json?` (disputed lines, letter items, referral target), `OfficerAction.action` values: `approve`, `override`, `query_raised`, `refer_siu`, `refer_medical`, `refer_lead`, `signoff`, `undo`, `reopen`, `fraud_dismissed` | Rollout's reason categories; line-level disagreement; letters | `prisma/schema.prisma` |
| S4 | `claim.opened` audit event (first open per user per claim per 10 minutes) | Officer handling time | written by the claim view |
| S5 | Register `core.push` and `core.reconcile` job handlers | Decisions must reach the core and status must be visible | `src/lib/pipeline/index.ts` |
| S6 | Non-cascading audit relation (known gap 1 in architecture.md) | Audit history must survive claim deletion | `prisma/schema.prisma` |

---

## 9. Build work packages

Order: **WP1 first** (it owns the schema, auth, theme and shared components; about 1 day for one agent). Then **WP2, WP3, WP4 in parallel**, each on its own branch from WP1, touching disjoint files. Every package must run `bun run lint`, `bunx tsc --noEmit`, and `bun test`, and must not change `src/lib/evals/hook.ts` response shapes. Run TasteLab on the claim view layout (three-pane vs alternatives) before WP3 starts, per `ctx/design.md`.

### WP1: Foundation (auth, users, theme, shell, schema)

- **Touches:** `prisma/schema.prisma` (S1, S2, S3, S6) + migration; `src/app/globals.css` (section 6 tokens, `.dark`); `src/app/layout.tsx` (theme class); `src/app/(app)/layout.tsx` (top bar shell); `src/proxy.ts`; `src/lib/auth/session.ts`, `src/lib/auth/dal.ts`, `src/lib/auth/password.ts`; `src/app/sign-in/**`, `src/app/invite/[token]/**`, `src/app/account/**`, `src/app/(app)/admin/users/**`; `src/app/api/auth/**`, `src/app/api/users/**`; `src/api/auth.ts`, `src/api/users.ts`; `src/components/ui/*` (install every shadcn component listed in 3.0); `src/components/app/*` (top bar, user menu, idle-lock dialog, `StatusChip`, `DecisionBadge`, `ConfidenceBand`, `SlaChip`, shortcut sheet); `src/hooks/use-shortcuts.ts`; `src/lib/format.ts` (dates, nights, INR wrappers over `money.ts`); `scripts/create-admin.ts`; `src/app/page.tsx` (landing fixes from section 7).
- **Done when:** an admin can invite an officer, the officer sets a password, signs in, sees an empty `(app)` shell, idle lock works, dark mode works, role checks reject an officer on `/admin/users`.

### WP2: Queue, assignment and intake

- **Touches:** `src/app/(app)/claims/page.tsx` and `src/app/(app)/claims/_components/**` (queue table, tabs, filters, pick next); `src/app/(app)/claims/new/**`; `src/app/api/claims/route.ts` (GET list, POST register + files); `src/app/api/claims/assign/route.ts` (pick next, assign, reassign); `src/app/api/claims/[id]/retry/route.ts`; `src/api/claims.ts`; `src/lib/claims/queue.ts` (queries, status derivation, SLA calculation); `src/lib/claims/intake.ts` (shared with the eval hook's ingest path by import, without changing the hook).
- **Uses from WP1:** `StatusChip`, `SlaChip`, `DecisionBadge`, `use-shortcuts`, DAL.
- **Done when:** registering a claim with 3 files shows it processing in the queue; pick next assigns atomically (tested with two concurrent calls); all states in 3.1 render.

### WP3: Claim view and decisions

- **Touches:** `src/app/(app)/claims/[id]/**`; `src/components/claim/**` (page rail, document checklist, viewer with overlay, summary, waterfall, lines table, fraud cards and evidence renderer, identity grid, history timeline, decision bar, override dialog, query dialog, refer menu, `SourcedValue`, `SourcedAmount`); `src/app/api/claims/[id]/pages/[pageId]/route.ts` (page bytes, cache headers, auth); `src/app/api/claims/[id]/decision/route.ts` (approve, override, query, refer, sign-off, undo, reopen); `src/app/api/claims/[id]/opened/route.ts` (S4); `src/api/claim-view.ts`, `src/api/decisions.ts`; `src/lib/claims/provenance.ts` (waterfall grouping and the sum guard, evidence page-id walker, reason sentences of 4.4); `src/lib/pipeline/index.ts` (S5: register `core.push`, `core.reconcile`).
- **Uses from WP1:** components, DAL, schema fields. Does not touch `src/app/(app)/claims/page.tsx`.
- **Done when:** on gold claims CLM008 (total mismatch query), CLM013 (sub-limit then co-pay), and CLM016 (impossible dates) the waterfall sums exactly, every fact opens its page, override requires category and note and writes `OfficerAction` + `AuditEvent` + `CoreSubmission`, Undo cancels within 10 s, and the core status chip moves to confirmed against the sandbox. Unit tests for `provenance.ts` cover the sum guard and every evidence shape in `checks.ts`.

### WP4: Metrics, audit log and grounded chat

- **Touches:** `src/app/(app)/metrics/**`; `src/app/(app)/audit/**`; `src/lib/metrics.ts` (turnaround, stage times, ageing, override rate, agreement, cost, planted-claim catch rate); `src/app/api/metrics/route.ts`, `src/app/api/audit/route.ts` (list + CSV); `src/api/metrics.ts`, `src/api/audit.ts`; `src/components/claim-chat/**` (panel, citation chips); `src/app/api/claims/[id]/chat/route.ts` (grounded on that claim only, citations required, `LlmCall` + `AuditEvent`); `src/api/chat.ts`; `src/lib/chat/context.ts`.
- **Uses from WP1:** components, DAL, `chart` component and chart tokens.
- **Integration after merge:** WP3's Ask tab imports `@/components/claim-chat/panel`. WP3 renders a placeholder ("Ask is not available yet") until WP4 merges; the swap is a one-line import change done when merging WP4.
- **Done when:** metrics on seeded data match a hand calculation for 5 claims; every tile's click-through lists exactly the claims it counts; chat refuses to answer without a citation and never shows another claim's data.

### Out of package (owner's decision)

B1 (bbox and quotes from extraction) changes the extraction contract and the eval-scored path, so it should be done by whoever owns extraction, with the extraction tests re-run. The workbench works without it at page level.

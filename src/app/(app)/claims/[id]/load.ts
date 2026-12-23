import "server-only";
import { db } from "@/lib/db";
import { can } from "@/lib/auth/roles";
import type { SessionUser } from "@/lib/auth/dal";
import { deriveClaimChip } from "@/lib/claim-status";
import { confidenceBand } from "@/lib/confidence";
import { CORE_DECIDED_STATUS, decisionInForce, deriveRequestId } from "@/lib/core/push";
import { rulesetForPlan } from "@/lib/adjudication/policies";
import { compareDates, nightsBetween, parseDate } from "@/lib/claim-utils";
import { formatDate, formatDateTime, formatInr, formatStay } from "@/lib/format";
import {
  buildWaterfall,
  checksBeforeApproving,
  collectEvidenceRefs,
  describeEvidence,
  humanKey,
  identityRows,
  proposalSentence,
  readBox,
  signalClause,
  signalHeadline,
  type AdjLine,
  type AdjStep,
} from "@/lib/claims/provenance";
import { KYC_THRESHOLD_PAISE, OVERRIDE_REASON_CATEGORIES, requiredDocuments } from "@/lib/claims/config";
import type { PageExtraction } from "@/lib/types";
import type { ClaimViewData, ViewEvent, ViewPage, ViewReferral } from "@/components/claim/types";
import type { DecisionValue } from "@/components/app/decision-badge";

const FIELD_LABEL: Record<string, string> = {
  patientName: "Patient name",
  admissionDate: "Admission date",
  dischargeDate: "Discharge date",
  diagnosis: "Diagnosis",
  procedure: "Procedure",
  hospital: "Hospital",
  billNumber: "Bill number",
  roomType: "Room type",
};
const DATE_FIELDS = new Set(["admissionDate", "dischargeDate"]);

const REFERRAL_LABEL: Record<string, string> = { refer_siu: "Referred to SIU", refer_medical: "Referred to medical officer", refer_lead: "Referred to team lead" };
const CATEGORY_LABEL = Object.fromEntries(OVERRIDE_REASON_CATEGORIES.map((c) => [c.id, c.label]));

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function loadClaimView(claimId: string, user: SessionUser): Promise<ClaimViewData | null> {
  const claim = await db.claim.findFirst({
    where: { OR: [{ id: claimId }, { externalId: claimId }] },
    include: {
      assignedTo: { select: { name: true } },
      documents: { select: { id: true, filename: true, sourceUrl: true, createdAt: true, sizeBytes: true } },
      pages: { omit: { bytes: true } },
      fieldsList: true,
      lineItems: { orderBy: { position: "asc" } },
      adjudications: { orderBy: { createdAt: "desc" } },
      fraudSignals: { orderBy: { createdAt: "asc" } },
      officerActions: { orderBy: { createdAt: "asc" } },
      coreSubmissions: { orderBy: { createdAt: "asc" } },
      auditEvents: { orderBy: { createdAt: "desc" }, take: 300 },
      jobs: { where: { kind: "core.push", status: "queued" }, orderBy: { runAfter: "desc" }, take: 1 },
    },
  });
  if (!claim) return null;

  // Upload order comes from the received event's file list; documents are stored concurrently.
  const received = [...claim.auditEvents].reverse().find((e) => e.type === "claim.received" || e.type === "claim.resubmitted");
  const fileOrder = ((received?.payload as { files?: string[] } | null)?.files ?? []) as string[];
  const docRank = (d: { sourceUrl: string | null; createdAt: Date }) => {
    const i = d.sourceUrl ? fileOrder.indexOf(d.sourceUrl) : -1;
    return i >= 0 ? i : fileOrder.length + d.createdAt.getTime() / 1e13;
  };
  const docs = [...claim.documents].sort((a, b) => docRank(a) - docRank(b));
  const docIndex = new Map(docs.map((d, i) => [d.id, i]));
  const docById = new Map(docs.map((d) => [d.id, d]));
  const orderedPages = [...claim.pages].sort((a, b) => (docIndex.get(a.documentId) ?? 0) - (docIndex.get(b.documentId) ?? 0) || a.pageIndex - b.pageIndex);
  const pageNumber = new Map(orderedPages.map((p, i) => [p.id, i + 1]));

  const totalMismatchPages = new Set(claim.fraudSignals.filter((s) => s.type === "total_mismatch").flatMap((s) => collectEvidenceRefs(s.evidence).pageIds));
  const duplicateOf = new Map<string, string>();
  for (const s of claim.fraudSignals) {
    const e = s.evidence as { check?: string; pageId?: string; duplicateOfPageId?: string };
    if (e.check === "same_claim_duplicate_page" && e.pageId && e.duplicateOfPageId) duplicateOf.set(e.pageId, e.duplicateOfPageId);
  }

  const pages: ViewPage[] = orderedPages.map((p) => {
    const ruleFlagged = totalMismatchPages.has(p.id);
    const dup = duplicateOf.get(p.id);
    return {
      id: p.id,
      number: pageNumber.get(p.id)!,
      documentId: p.documentId,
      filename: docById.get(p.documentId)?.filename ?? "file",
      docType: p.docType,
      confidence: p.confidence,
      handwritten: p.handwritten,
      language: p.language,
      status: p.status,
      error: p.error,
      band: p.status === "done" ? confidenceBand({ confidence: p.confidence, handwritten: p.handwritten, language: p.language, ruleFlagged }) : "low",
      ruleFlagged,
      duplicateOfNumber: dup ? (pageNumber.get(dup) ?? null) : null,
      missingFile: (docById.get(p.documentId)?.sizeBytes ?? 0) === 0,
    };
  });

  const member = claim.member as ClaimViewData["member"];
  const ruleset = rulesetForPlan(member?.plan);
  const latest = claim.adjudications[0] ?? null;
  const adjLines = (latest?.lines ?? []) as unknown as AdjLine[];
  const adjSteps = (latest?.steps ?? []) as unknown as AdjStep[];
  const cites = (latest?.citations ?? {}) as { citations?: { clause: string; plan: string; text: string }[]; reasons?: string[] };
  const adjLineByPos = new Map(adjLines.map((l) => [l.position, l]));
  const fieldsByName = new Map(claim.fieldsList.map((f) => [f.name, f]));
  const fieldValue = (name: string) => fieldsByName.get(name)?.value ?? null;
  const pageById = new Map(pages.map((p) => [p.id, p]));

  const fields = Object.keys(FIELD_LABEL).map((name) => {
    const f = fieldsByName.get(name);
    const value = f?.value ?? null;
    return {
      name,
      label: FIELD_LABEL[name],
      value,
      display: value && DATE_FIELDS.has(name) ? formatDate(value) : value,
      pageId: f?.pageId ?? null,
      box: readBox(f?.bbox),
      sourceText: f?.sourceText ?? null,
    };
  });

  const lines = claim.lineItems.map((l) => {
    const adj = adjLineByPos.get(l.position);
    const band = l.pageId ? pageById.get(l.pageId)?.band : undefined;
    const decidedBy = adj?.decidedBy ?? null;
    return {
      position: l.position,
      description: l.description,
      category: l.category,
      quantity: l.quantity,
      ratePaise: l.ratePaise,
      billedPaise: adj ? adj.billedPaise : l.amountPaise,
      payablePaise: adj ? adj.payablePaise : l.payablePaise,
      reason: adj?.reason ?? l.reason,
      clauses: adj?.clauses ?? l.clauses,
      pageId: l.pageId,
      box: readBox(l.bbox),
      decidedBy,
      needsLook: decidedBy === "clause_reasoning" || (decidedBy === "extraction_category" && /officer to confirm/i.test(adj?.reason ?? "")) || (band != null && band !== "high"),
    };
  });

  const byPage = new Map<string | null, number>();
  for (const l of claim.lineItems) byPage.set(l.pageId, (byPage.get(l.pageId) ?? 0) + l.amountPaise);
  const billedLinesByPage = [...byPage.entries()].map(([pageId, subtotalPaise]) => {
    const page = pageId ? claim.pages.find((p) => p.id === pageId) : null;
    const printed = (page?.extraction as PageExtraction | null)?.printed_total;
    return { pageId, pageNumber: pageId ? (pageNumber.get(pageId) ?? null) : null, subtotalPaise, printedPaise: printed == null ? null : Math.round(printed * 100) };
  });

  const clauses = (cites.citations ?? []).map((c) => ({ ...c, title: ruleset?.clauses[c.clause]?.title ?? null }));
  // Clauses on lines that the engine did not list in citations (e.g. coverage 2.1) still need their wording.
  for (const id of new Set([...adjLines.flatMap((l) => l.clauses), ...adjSteps.flatMap((s) => s.clauses)])) {
    if (!clauses.some((c) => c.clause === id) && ruleset?.clauses[id]) clauses.push({ clause: id, plan: ruleset.plan, text: ruleset.clauses[id].text, title: ruleset.clauses[id].title });
  }

  // ---- Officer state ----
  const userIds = new Set<string>();
  for (const a of claim.officerActions) userIds.add(a.officerId);
  for (const e of claim.auditEvents) if (e.actor.startsWith("officer:")) userIds.add(e.actor.slice(8));
  const users = await db.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true } });
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? "Unknown officer";

  const inForce = decisionInForce(claim.officerActions, latest?.id ?? null);
  const inForceDetails = (inForce?.action.details ?? {}) as { signoffReason?: "rejection" | "approval_limit" | null };
  const decision: ClaimViewData["decision"] = inForce
    ? {
        actionId: inForce.action.id,
        kind: inForce.action.action as "approve" | "override",
        decision: inForce.action.toDecision as DecisionValue,
        payablePaise: inForce.action.toPaise ?? 0,
        makerId: inForce.action.officerId,
        makerName: nameOf(inForce.action.officerId),
        at: inForce.action.createdAt.toISOString(),
        note: inForce.action.reason,
        reasonCategory: inForce.action.reasonCategory ? (CATEGORY_LABEL[inForce.action.reasonCategory] ?? inForce.action.reasonCategory) : null,
        needsSignoff: inForce.needsSignoff,
        signoffReason: inForceDetails.signoffReason ?? (inForce.action.toDecision === "reject" ? "rejection" : null),
        signoff: inForce.signoff ? { by: nameOf(inForce.signoff.officerId), at: inForce.signoff.createdAt.toISOString() } : null,
      }
    : null;

  const submissions = claim.coreSubmissions.map((s, i) => ({
    id: s.id,
    requestId: s.requestId,
    decision: s.decision as DecisionValue,
    payablePaise: s.payablePaise,
    status: s.status,
    attempts: s.attempts,
    referenceNumber: s.referenceNumber,
    coreStatus: s.coreStatus,
    corePayablePaise: s.corePayablePaise,
    lastError: s.lastError,
    createdAt: s.createdAt.toISOString(),
    submittedAt: iso(s.submittedAt),
    reconciledAt: iso(s.reconciledAt),
    amendment: i > 0,
    mismatch: !!s.reconciledAt && (s.corePayablePaise !== s.payablePaise || s.coreStatus !== CORE_DECIDED_STATUS),
  }));
  const expectedRequestId = decision && decision.decision !== "query" ? deriveRequestId(claim.id, decision.decision, decision.payablePaise, decision.actionId) : null;
  const current = submissions.find((s) => s.requestId === expectedRequestId) ?? null;
  const pendingJob = claim.jobs[0] ?? null;

  const signals = claim.fraudSignals.map((s) => {
    const evidence = (s.evidence ?? {}) as Record<string, unknown>;
    const reviewAction = [...claim.officerActions].reverse().find((a) => (a.action === "refer_siu" || a.action === "fraud_dismissed") && (a.details as { signalId?: string } | null)?.signalId === s.id);
    return {
      id: s.id,
      type: s.type,
      severity: s.severity,
      headline: signalHeadline(s.message),
      clause: signalClause(s.message),
      view: describeEvidence(s.type, evidence),
      pageIds: collectEvidenceRefs(evidence).pageIds,
      review: reviewAction
        ? { verdict: reviewAction.action === "refer_siu" ? ("refer_siu" as const) : ("dismissed" as const), by: nameOf(reviewAction.officerId), at: reviewAction.createdAt.toISOString(), note: reviewAction.reason }
        : null,
    };
  });
  const severityRank: Record<string, number> = { high: 0, medium: 1, low: 2 };
  signals.sort((a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3));

  const payableForChecks = decision?.payablePaise ?? latest?.payablePaise ?? 0;
  const checks = latest
    ? checksBeforeApproving({
        pages: pages.map((p) => ({ pageId: p.id, number: p.number, docType: p.docType, status: p.status, error: p.error, handwritten: p.handwritten, band: p.band })),
        lines: adjLines,
        signals: claim.fraudSignals.map((s) => ({ id: s.id, severity: s.severity, message: s.message, type: s.type })),
        payablePaise: payableForChecks,
        kycThresholdPaise: KYC_THRESHOLD_PAISE,
      })
    : [];

  const identity = {
    rows: identityRows(
      member,
      fieldValue("admissionDate"),
      orderedPages
        .filter((p) => p.extraction)
        .map((p) => {
          const e = p.extraction as PageExtraction;
          return { pageId: p.id, number: pageNumber.get(p.id)!, docType: p.docType, name: e.patient_name, age: e.patient_age, gender: e.patient_gender, policyNumber: e.policy_number };
        }),
    ),
    kycNeeded: payableForChecks >= KYC_THRESHOLD_PAISE,
  };

  const admission = parseDate(fieldValue("admissionDate"));
  const start = parseDate(member?.firstPolicyStartDate);
  const copayStep = adjSteps.find((s) => /co-pay/i.test(s.label));
  const policy = member
    ? {
        planName: ruleset?.planName ?? member.plan,
        daysSinceStart: admission && start && compareDates(admission, start) >= 0 ? nightsBetween(start, admission) : null,
        copay: copayStep ? copayStep.label : ruleset?.copays.length ? `No co-pay applies (${ruleset.copays.map((c) => c.label).join("; ")})` : "The plan has no co-pay",
      }
    : null;

  const referrals: ViewReferral[] = claim.officerActions
    .filter((a) => a.action in REFERRAL_LABEL)
    .map((a) => ({ kind: a.action, label: REFERRAL_LABEL[a.action], by: nameOf(a.officerId), at: a.createdAt.toISOString(), note: a.reason }));

  const lastQuery = [...claim.officerActions].reverse().find((a) => a.action === "query_raised");
  const queryDetails = (lastQuery?.details ?? {}) as { items?: string[]; recipient?: string };
  const openQuery =
    claim.workflowState === "awaiting_documents" && lastQuery
      ? { at: lastQuery.createdAt.toISOString(), by: nameOf(lastQuery.officerId), items: queryDetails.items ?? [], recipient: queryDetails.recipient ?? "hospital" }
      : null;

  const failedPages = pages.filter((p) => p.status === "failed").length;
  const chip = deriveClaimChip({
    status: claim.status,
    progress: claim.progress,
    pages: { done: pages.filter((p) => p.status !== "pending").length, total: pages.length },
    error: claim.error,
    decision: latest?.decision ?? claim.decision,
    hasHighFraud: claim.fraudSignals.some((s) => s.severity === "high"),
    failedPages,
    workflowState: claim.workflowState,
    signoffReason: decision?.signoffReason ?? "rejection",
    decidedAt: decision && !(decision.needsSignoff && !decision.signoff) ? (claim.decidedAt ?? decision.at) : null,
    core: current ? { status: current.status, attempts: Math.max(current.attempts, 1), referenceNumber: current.referenceNumber, reconciledAt: current.reconciledAt, mismatch: current.mismatch } : null,
  });

  const timeline = claim.auditEvents.map((e) => describeEvent(e, nameOf, pageNumber));

  const facts = { patient: fieldValue("patientName") ?? member?.memberName ?? null };
  const ageGender = member ? `${member.age} ${member.gender}` : null;
  return {
    claim: {
      id: claim.id,
      externalId: claim.externalId,
      policyNumber: claim.policyNumber,
      claimType: claim.claimType,
      network: claim.network,
      status: claim.status,
      stage: claim.stage,
      progress: claim.progress,
      error: claim.error,
      receivedAt: claim.receivedAt.toISOString(),
      workflowState: claim.workflowState,
      assignee: claim.assignedTo?.name ?? null,
      patientLine: [facts.patient, ageGender].filter(Boolean).join(", "),
      stay: fieldValue("admissionDate") || fieldValue("dischargeDate") ? formatStay(fieldValue("admissionDate"), fieldValue("dischargeDate")) : null,
    },
    member,
    policy,
    pages,
    checklist: requiredDocuments(claim.claimType).map((r) => ({ ...r, pages: pages.filter((p) => p.docType === r.docType && p.status === "done").map((p) => p.number) })),
    fields,
    lines,
    billedLinesByPage,
    adjudication: latest
      ? {
          id: latest.id,
          decision: latest.decision as DecisionValue,
          billedPaise: latest.billedPaise,
          payablePaise: latest.payablePaise,
          engineVersion: latest.engineVersion,
          rulesetVersion: latest.rulesetVersion,
          createdAt: latest.createdAt.toISOString(),
          steps: adjSteps,
          reasons: cites.reasons ?? [],
          versions: claim.adjudications.length,
        }
      : null,
    clauses,
    waterfall: latest ? buildWaterfall({ decision: latest.decision, billedPaise: latest.billedPaise, payablePaise: latest.payablePaise, steps: adjSteps, lines: adjLines }) : null,
    proposal: latest
      ? proposalSentence({
          decision: latest.decision,
          billedPaise: latest.billedPaise,
          payablePaise: latest.payablePaise,
          steps: adjSteps,
          lines: adjLines,
          reasons: cites.reasons ?? [],
          plan: ruleset?.planName ?? member?.plan ?? null,
          signals: claim.fraudSignals.map((s) => ({ type: s.type, severity: s.severity, message: s.message, evidence: (s.evidence ?? {}) as Record<string, unknown> })),
          nonPayableClause: ruleset?.nonPayables.clause,
        })
      : null,
    signals,
    checks,
    identity,
    decision,
    pendingPush: pendingJob ? { runAfter: pendingJob.runAfter.toISOString() } : null,
    submissions,
    chip,
    referrals,
    openQuery,
    timeline,
    viewer: { id: user.id, name: user.name, role: user.role, canDecide: can(user.role, "claims.decide"), canSignoff: can(user.role, "claims.signoff"), canReopen: can(user.role, "claims.reopen") },
  };
}

type AuditRow = { id: string; actor: string; type: string; payload: unknown; createdAt: Date };

function actorLabel(actor: string, nameOf: (id: string) => string) {
  if (actor.startsWith("officer:")) return nameOf(actor.slice(8));
  if (actor === "core") return "Core system";
  if (actor === "llm") return "Reading model";
  return "System";
}

const money = (v: unknown) => (typeof v === "number" ? formatInr(v) : "");
const DECISION_WORD: Record<string, string> = { approve: "Approve", partial: "Partial", reject: "Reject", query: "Query" };
const pair = (x: unknown) => {
  const o = (x ?? {}) as { decision?: string; payablePaise?: number };
  return `${DECISION_WORD[o.decision ?? ""] ?? o.decision ?? "?"} ${money(o.payablePaise)}`.trim();
};

// One human sentence per event type (UX spec 3.3.8); the payload goes into a key/value list, not raw JSON.
function describeEvent(e: AuditRow, nameOf: (id: string) => string, pageNumber: Map<string, number>): ViewEvent {
  const p = (e.payload ?? {}) as Record<string, unknown>;
  const who = actorLabel(e.actor, nameOf);
  const page = (id: unknown) => (typeof id === "string" && pageNumber.has(id) ? `Page ${pageNumber.get(id)}` : "A page");
  let sentence: string;
  switch (e.type) {
    case "claim.received":
      sentence = `Claim received with ${Array.isArray(p.files) ? p.files.length : "its"} files`;
      break;
    case "claim.resubmitted":
      sentence = "Claim submitted again with new files";
      break;
    case "claim.files_ingested":
      sentence = `Files stored: ${p.stored ?? "?"} of ${p.count ?? "?"}${p.failed ? `, ${p.failed} failed` : ""}`;
      break;
    case "claim.file_failed":
      sentence = `File ${p.filename ?? ""} could not be stored: ${p.reason ?? ""}`;
      break;
    case "page.extract_failed":
      sentence = `${page(p.pageId)} could not be read: ${String(p.error ?? "").split("\n")[0]}`;
      break;
    case "core.policy_fetched":
      sentence = `Policy ${p.policyNumber ?? ""} fetched from core`;
      break;
    case "claim.adjudicated":
      sentence = `Adjudicated: ${pair(p)}`;
      break;
    case "claim.opened":
      sentence = `${who} opened the claim`;
      break;
    case "officer.approve":
      sentence = `${who} approved the proposal: ${pair(p.to)}`;
      break;
    case "officer.override":
      sentence = `${who} changed ${pair(p.from)} → ${pair(p.to)}. Reason: ${CATEGORY_LABEL[String(p.reasonCategory)] ?? p.reasonCategory}. "${p.note ?? ""}"`;
      break;
    case "signoff.requested":
      sentence = p.reason === "approval_limit" ? "Sent for team lead approval (above the officer's limit)" : "Sent for rejection sign-off";
      break;
    case "crc.approved":
      sentence = `${who} signed off the rejection (Claims Review Committee)`;
      break;
    case "crc.returned":
    case "signoff.returned":
      sentence = `${who} returned the decision to the officer: "${p.note ?? ""}"`;
      break;
    case "signoff.approved":
      sentence = `${who} approved the decision above the officer's limit`;
      break;
    case "officer.undo":
      sentence = `${who} undid the decision before it was sent`;
      break;
    case "officer.reopen":
      sentence = `${who} reopened the claim: "${p.note ?? ""}"`;
      break;
    case "officer.query_raised":
      sentence = `${who} raised a query to the ${p.recipient ?? "hospital"} for ${Array.isArray(p.items) ? p.items.length : 0} items`;
      break;
    case "officer.query_closed":
      sentence = `${who} marked the queried documents as received`;
      break;
    case "officer.refer_siu":
    case "officer.refer_medical":
    case "officer.refer_lead":
      sentence = `${who} ${REFERRAL_LABEL[e.type.slice(8)]?.toLowerCase() ?? "referred the claim"}: "${p.note ?? ""}"`;
      break;
    case "officer.signal_dismissed":
      sentence = `${who} recorded a signal as not a concern: "${p.note ?? ""}"`;
      break;
    case "core.submitted":
      sentence = `Sent to core: ${pair(p)}, ref ${p.referenceNumber ?? "?"}`;
      break;
    case "core.submit_failed":
      sentence = `Core did not accept the decision${p.permanent ? "" : " yet (will retry)"}: ${String(p.error ?? "").split("\n")[0]}`;
      break;
    case "core.push_refused":
      sentence = `Not sent to core: ${p.error ?? ""}`;
      break;
    case "core.reconciled":
      sentence = `Core confirmed ref ${p.referenceNumber ?? "?"}: status and payable match`;
      break;
    case "core.mismatch":
      sentence = `Core disagrees: ${Array.isArray(p.mismatches) ? p.mismatches.join("; ") : ""}`;
      break;
    case "job.dead":
      sentence = `A background step stopped after its last retry (${p.kind ?? "job"})`;
      break;
    default:
      sentence = humanKey(e.type.replace(/\./g, " "));
  }
  const details = Object.entries(p)
    .filter(([, v]) => v != null && v !== "")
    .map(([key, v]) => ({
      key: humanKey(key),
      value: /Paise$/.test(key) && typeof v === "number" ? formatInr(v) : typeof v === "string" ? (/(At|Date)$/.test(key) ? formatDateTime(v) || v : v) : JSON.stringify(v),
    }));
  const group = e.actor.startsWith("officer:") ? "officer" : e.actor === "core" || e.type.startsWith("core.") ? "core" : "system";
  return { id: e.id, at: e.createdAt.toISOString(), actor: who, group, type: e.type, sentence, details };
}


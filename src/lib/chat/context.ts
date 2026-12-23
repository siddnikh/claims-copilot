import "server-only";
import { db } from "@/lib/db";
import { rulesetForPlan } from "@/lib/adjudication/policies";
import type { Citable } from "@/lib/chat/citations";

// Everything the officer chat may know about one claim, and nothing about any other. Only rows whose
// claimId is this claim are read, and fraud evidence (which can name another claim) is reduced to the
// signal's own sentence with cross-claim references removed.

export type ChatPageSource = { label: string; pageId: string; docType: string | null; filename: string; pageNumber: number };
export type ChatClauseSource = { id: string; title: string; text: string };

export type ChatContext = {
  claimId: string;
  externalId: string;
  pages: ChatPageSource[];
  clauses: ChatClauseSource[];
  citable: Citable;
  // Trusted: the policy wording. Untrusted: everything read from the claim's documents.
  policyBlock: string;
  claimBlock: string;
};

type Json = unknown;

export type ClaimChatData = {
  claim: {
    id: string;
    externalId: string;
    claimType: string;
    network: boolean;
    status: string;
    member: Json;
    totalBilledPaise: number | null;
    decision: string | null;
    payablePaise: number | null;
    fraudFlags: string[];
  };
  pages: { id: string; documentId: string; pageIndex: number; docType: string | null; confidence: number | null; handwritten: boolean | null; language: string | null; status: string; extraction: Json; filename: string }[];
  fields: { name: string; value: string | null; pageId: string | null; confidence: number | null }[];
  lines: { position: number; description: string; category: string; quantity: number | null; ratePaise: number | null; amountPaise: number; payablePaise: number | null; reason: string | null; clauses: string[]; pageId: string | null }[];
  adjudication: { decision: string; payablePaise: number; billedPaise: number; steps: Json; citations: Json; engineVersion: string; rulesetVersion: string } | null;
  fraud: { type: string; severity: string; message: string; evidence: Json }[];
};

// Escaping < and > means nothing inside the data can close the delimiter tag or open a new one.
const safeJson = (v: unknown) => JSON.stringify(v, null, 1).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");

function memberSummary(member: Json) {
  if (!member || typeof member !== "object" || Array.isArray(member)) return null;
  const m = member as Record<string, unknown>;
  const pick = (k: string) => (k in m ? m[k] : undefined);
  return { plan: pick("plan"), memberName: pick("memberName"), age: pick("age"), gender: pick("gender"), sumInsuredPaise: pick("sumInsuredPaise"), firstPolicyStartDate: pick("firstPolicyStartDate") };
}

function collectStrings(v: unknown, out: Set<string>) {
  if (typeof v === "string") out.add(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => collectStrings(x, out));
}

function fraudForChat(f: ClaimChatData["fraud"][number], labelOf: Map<string, string>) {
  const evidence = f.evidence && typeof f.evidence === "object" ? (f.evidence as Record<string, unknown>) : {};
  const crossClaim = evidence.check === "cross_claim_duplicate";
  const strings = new Set<string>();
  collectStrings(f.evidence, strings);
  const pages = [...strings].filter((s) => labelOf.has(s)).map((s) => labelOf.get(s));
  return {
    type: f.type,
    severity: f.severity,
    message: crossClaim ? "The same bill was already submitted on another claim (clause 7.4). Details of the other claim are only in the Fraud tab." : f.message,
    pages,
  };
}

export function buildChatContext(data: ClaimChatData): ChatContext {
  const ordered = [...data.pages].sort((a, b) => a.documentId.localeCompare(b.documentId) || a.pageIndex - b.pageIndex);
  const pages: ChatPageSource[] = ordered.map((p, i) => ({ label: `p${i + 1}`, pageId: p.id, docType: p.docType, filename: p.filename, pageNumber: p.pageIndex + 1 }));
  const labelOf = new Map(pages.map((p) => [p.pageId, p.label]));
  const label = (pageId: string | null) => (pageId ? (labelOf.get(pageId) ?? null) : null);

  const member = memberSummary(data.claim.member);
  const ruleset = rulesetForPlan(typeof member?.plan === "string" ? member.plan : null);
  const clauseMap = new Map<string, ChatClauseSource>();
  if (ruleset) for (const c of Object.values(ruleset.clauses)) clauseMap.set(c.id, { id: c.id, title: c.title, text: c.text });
  const adjCitations = (data.adjudication?.citations as { citations?: { clause: string; text: string }[] } | null)?.citations ?? [];
  for (const c of adjCitations) if (!clauseMap.has(c.clause)) clauseMap.set(c.clause, { id: c.clause, title: `Clause ${c.clause}`, text: c.text });
  const clauses = [...clauseMap.values()].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  const policyBlock = clauses.length
    ? [
        `Policy wording for plan ${ruleset ? `${ruleset.planName} (${ruleset.plan}, UIN ${ruleset.uin})` : "unknown"}. Cite a clause as [§<id>].`,
        ...clauses.map((c) => `§${c.id} ${c.title}: ${c.text}`),
      ].join("\n")
    : "No policy wording is available for this claim's plan.";

  const adjReasons = (data.adjudication?.citations as { reasons?: string[] } | null)?.reasons ?? [];
  const claimData = {
    claim: {
      reference: data.claim.externalId,
      claimType: data.claim.claimType,
      network: data.claim.network,
      status: data.claim.status,
      totalBilledRupees: data.claim.totalBilledPaise == null ? null : data.claim.totalBilledPaise / 100,
      copilotDecision: data.claim.decision,
      copilotPayableRupees: data.claim.payablePaise == null ? null : data.claim.payablePaise / 100,
      fraudFlags: data.claim.fraudFlags,
    },
    memberRecordFromCore: member,
    pages: ordered.map((p) => ({
      page: labelOf.get(p.id),
      file: p.filename,
      pageInFile: p.pageIndex + 1,
      docType: p.docType,
      readingConfidence: p.confidence,
      handwritten: p.handwritten,
      language: p.language,
      readStatus: p.status,
      extraction: p.extraction,
    })),
    fields: data.fields.map((f) => ({ name: f.name, value: f.value, page: label(f.pageId), confidence: f.confidence })),
    billLines: [...data.lines]
      .sort((a, b) => a.position - b.position)
      .map((l) => ({
        line: l.position,
        page: label(l.pageId),
        description: l.description,
        category: l.category,
        quantity: l.quantity,
        rateRupees: l.ratePaise == null ? null : l.ratePaise / 100,
        billedRupees: l.amountPaise / 100,
        payableRupees: l.payablePaise == null ? null : l.payablePaise / 100,
        reason: l.reason,
        clauses: l.clauses,
      })),
    adjudication: data.adjudication
      ? {
          decision: data.adjudication.decision,
          billedRupees: data.adjudication.billedPaise / 100,
          payableRupees: data.adjudication.payablePaise / 100,
          stepsAfterLines: (Array.isArray(data.adjudication.steps) ? data.adjudication.steps : []).map((s: { label?: string; deltaPaise?: number; runningPaise?: number; clauses?: string[] }) => ({
            step: s.label,
            changeRupees: typeof s.deltaPaise === "number" ? s.deltaPaise / 100 : null,
            runningRupees: typeof s.runningPaise === "number" ? s.runningPaise / 100 : null,
            clauses: s.clauses ?? [],
          })),
          reasons: adjReasons,
          engineVersion: data.adjudication.engineVersion,
          rulesetVersion: data.adjudication.rulesetVersion,
        }
      : null,
    fraudAndReviewSignals: data.fraud.map((f) => fraudForChat(f, labelOf)),
  };

  return {
    claimId: data.claim.id,
    externalId: data.claim.externalId,
    pages,
    clauses,
    citable: { pages: new Set(pages.map((p) => p.label)), clauses: new Set(clauses.map((c) => c.id)) },
    policyBlock,
    claimBlock: `<claim_data>\n${safeJson(claimData)}\n</claim_data>`,
  };
}

export async function loadChatData(claimId: string): Promise<ClaimChatData | null> {
  const claim = await db.claim.findUnique({
    where: { id: claimId },
    select: { id: true, externalId: true, claimType: true, network: true, status: true, member: true, totalBilledPaise: true, decision: true, payablePaise: true, fraudFlags: true },
  });
  if (!claim) return null;
  const byClaim = { where: { claimId } };
  const [pages, fields, lines, adjudication, fraud] = await Promise.all([
    db.page.findMany({
      ...byClaim,
      select: { id: true, documentId: true, pageIndex: true, docType: true, confidence: true, handwritten: true, language: true, status: true, extraction: true, document: { select: { filename: true } } },
    }),
    db.extractedField.findMany({ ...byClaim, select: { name: true, value: true, pageId: true, confidence: true }, orderBy: { name: "asc" } }),
    db.lineItem.findMany({
      ...byClaim,
      select: { position: true, description: true, category: true, quantity: true, ratePaise: true, amountPaise: true, payablePaise: true, reason: true, clauses: true, pageId: true },
    }),
    db.adjudication.findFirst({
      ...byClaim,
      orderBy: { createdAt: "desc" },
      select: { decision: true, payablePaise: true, billedPaise: true, steps: true, citations: true, engineVersion: true, rulesetVersion: true },
    }),
    db.fraudSignal.findMany({ ...byClaim, select: { type: true, severity: true, message: true, evidence: true }, orderBy: [{ type: "asc" }, { createdAt: "asc" }] }),
  ]);
  return { claim, pages: pages.map(({ document, ...p }) => ({ ...p, filename: document.filename })), fields, lines, adjudication, fraud };
}

export async function loadChatContext(claimId: string): Promise<ChatContext | null> {
  const data = await loadChatData(claimId);
  return data ? buildChatContext(data) : null;
}

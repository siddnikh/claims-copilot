import type { ClaimChip } from "@/lib/claim-status";
import type { Box, CheckItem, EvidenceView, IdentityRow, Waterfall } from "@/lib/claims/provenance";
import type { DecisionValue } from "@/components/app/decision-badge";

// Everything the claim view renders, assembled on the server by load.ts. Plain JSON only.

export type ViewPage = {
  id: string;
  number: number;
  documentId: string;
  filename: string;
  docType: string | null;
  confidence: number | null;
  handwritten: boolean | null;
  language: string | null;
  status: string;
  error: string | null;
  band: "high" | "check" | "low";
  ruleFlagged: boolean;
  duplicateOfNumber: number | null;
  missingFile: boolean;
};

export type ViewField = { name: string; label: string; value: string | null; display: string | null; pageId: string | null; box: Box | null; sourceText: string | null };

export type ViewLine = {
  position: number;
  description: string;
  category: string;
  quantity: number | null;
  ratePaise: number | null;
  billedPaise: number;
  payablePaise: number | null;
  reason: string | null;
  clauses: string[];
  pageId: string | null;
  box: Box | null;
  decidedBy: string | null;
  needsLook: boolean;
};

export type ViewClause = { clause: string; plan: string; title: string | null; text: string };

export type ViewSignal = {
  id: string;
  type: string;
  severity: string;
  headline: string;
  clause: string | null;
  view: EvidenceView;
  pageIds: string[];
  review: { verdict: "refer_siu" | "dismissed"; by: string; at: string; note: string | null } | null;
};

export type ViewSubmission = {
  id: string;
  requestId: string;
  decision: DecisionValue;
  payablePaise: number;
  status: string;
  attempts: number;
  referenceNumber: string | null;
  coreStatus: string | null;
  corePayablePaise: number | null;
  lastError: string | null;
  createdAt: string;
  submittedAt: string | null;
  reconciledAt: string | null;
  amendment: boolean;
  mismatch: boolean;
};

export type ViewEvent = {
  id: string;
  at: string;
  actor: string;
  group: "officer" | "system" | "core";
  type: string;
  sentence: string;
  details: { key: string; value: string }[];
};

export type ViewDecision = {
  actionId: string;
  kind: "approve" | "override";
  decision: DecisionValue;
  payablePaise: number;
  makerId: string;
  makerName: string;
  at: string;
  note: string | null;
  reasonCategory: string | null;
  needsSignoff: boolean;
  signoffReason: "rejection" | "approval_limit" | null;
  signoff: { by: string; at: string } | null;
};

export type ViewReferral = { kind: string; label: string; by: string; at: string; note: string | null };

export type ClaimViewData = {
  claim: {
    id: string;
    externalId: string;
    policyNumber: string;
    claimType: string;
    network: boolean;
    status: "queued" | "processing" | "ready" | "failed";
    stage: string;
    progress: number;
    error: string | null;
    receivedAt: string;
    workflowState: "none" | "awaiting_documents" | "pending_signoff" | "referred";
    assignee: string | null;
    patientLine: string;
    stay: string | null;
  };
  member: { memberName: string; age: number; gender: string; dateOfBirth: string; plan: string; sumInsuredPaise: number; firstPolicyStartDate: string; policyNumber: string } | null;
  policy: { planName: string | null; daysSinceStart: number | null; copay: string | null } | null;
  pages: ViewPage[];
  checklist: { docType: string; label: string; pages: number[] }[];
  fields: ViewField[];
  lines: ViewLine[];
  billedLinesByPage: { pageId: string | null; pageNumber: number | null; subtotalPaise: number; printedPaise: number | null }[];
  adjudication: {
    id: string;
    decision: DecisionValue;
    billedPaise: number;
    payablePaise: number;
    engineVersion: string;
    rulesetVersion: string;
    createdAt: string;
    steps: { label: string; deltaPaise: number; runningPaise: number; clauses: string[] }[];
    reasons: string[];
    versions: number;
  } | null;
  clauses: ViewClause[];
  waterfall: Waterfall | null;
  proposal: string | null;
  signals: ViewSignal[];
  checks: CheckItem[];
  identity: { rows: IdentityRow[]; kycNeeded: boolean };
  decision: ViewDecision | null;
  pendingPush: { runAfter: string } | null;
  submissions: ViewSubmission[];
  chip: ClaimChip;
  referrals: ViewReferral[];
  openQuery: { at: string; by: string; items: string[]; recipient: string } | null;
  timeline: ViewEvent[];
  viewer: { id: string; name: string; role: "officer" | "team_lead" | "admin"; canDecide: boolean; canSignoff: boolean; canReopen: boolean };
};

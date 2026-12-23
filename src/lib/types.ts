import { z } from "zod";

export const DOC_TYPES = ["bill", "discharge", "prescription", "id", "lab", "other"] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const LINE_CATEGORIES = [
  "room_rent",
  "icu",
  "nursing",
  "doctor",
  "surgeon",
  "anaesthetist",
  "ot",
  "pharmacy",
  "implant",
  "consumable",
  "diagnostic",
  "non_payable",
  "other",
] as const;
export type LineCategory = (typeof LINE_CATEGORIES)[number];

export const FRAUD_FLAGS = ["duplicate_bill", "impossible_dates", "total_mismatch", "name_age_mismatch"] as const;
export type FraudFlag = (typeof FRAUD_FLAGS)[number];

export const DECISIONS = ["approve", "partial", "reject", "query"] as const;
export type DecisionKind = (typeof DECISIONS)[number];

// Where a value sits on the page image the model saw (EXIF rotation applied), as 0-1 fractions of its width and
// height from the top-left corner. Model-estimated, so approximate.
// Fresh number schemas per use: shared instances become $ref definitions in the structured-output JSON schema.
const boxShape = () => ({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
export const BoxSchema = z.object(boxShape());
export type Box = z.infer<typeof BoxSchema>;

export const SOURCED_FIELDS = [
  "patient_name",
  "admission_date",
  "discharge_date",
  "diagnosis",
  "procedure",
  "hospital",
  "bill_number",
  "printed_total",
] as const;
export type SourcedField = (typeof SOURCED_FIELDS)[number];

// Plain required numbers and strings: the structured-output limit on nullable properties is already nearly used.
// A zero-size box or an empty quote means the model could not place the value; normalize drops it.
export const FieldSourceSchema = z.object({
  field: z.enum(SOURCED_FIELDS),
  ...boxShape(),
  quote: z.string(),
  confidence: z.number(),
});
export type FieldSource = z.infer<typeof FieldSourceSchema>;

// What the vision model returns for ONE page. Amounts are rupees as printed.
export const PageExtractionSchema = z.object({
  doc_type: z.enum(DOC_TYPES),
  confidence: z.number(),
  handwritten: z.boolean(),
  language: z.string(),
  patient_name: z.string().nullable(),
  patient_age: z.number().nullable(),
  patient_gender: z.string().nullable(),
  policy_number: z.string().nullable(),
  hospital: z.string().nullable(),
  admission_date: z.string().nullable(),
  discharge_date: z.string().nullable(),
  document_date: z.string().nullable(),
  diagnosis: z.string().nullable(),
  procedure: z.string().nullable(),
  bill_number: z.string().nullable(),
  room_type: z.string().nullable(),
  room_rate_per_day: z.number().nullable(),
  printed_total: z.number().nullable(),
  line_items: z.array(
    z.object({
      description: z.string(),
      category: z.enum(LINE_CATEGORIES),
      quantity: z.number().nullable(),
      rate: z.number().nullable(),
      amount: z.number(),
      // Optional so extractions stored before source boxes existed stay parseable.
      box: BoxSchema.nullable().optional(),
      quote: z.string().nullable().optional(),
    }),
  ),
  sources: z.array(FieldSourceSchema).optional(),
  notes: z.string().nullable(),
  // Defaults keep extractions stored before these fields existed parseable.
  accident_history: z
    .object({ stated: z.boolean(), quote: z.string().nullable() })
    .nullable()
    .default(null),
  contains_instructions: z.boolean().default(false),
  instructions_quote: z.string().nullable().default(null),
});
export type PageExtraction = z.infer<typeof PageExtractionSchema>;

// Member record from the core system (GetPolicy).
export type Member = {
  policyNumber: string;
  plan: string;
  memberName: string;
  age: number;
  gender: string;
  dateOfBirth: string;
  sumInsuredPaise: number;
  firstPolicyStartDate: string;
  // Sum insured left in the current policy year (after earlier claims, plus any bonus or restoration).
  // GetPolicy does not return it today, so it is unknown unless a caller fills it.
  availableSumInsuredPaise?: number | null;
};

// One value plus the page it came from, so every number in the UI links to its source.
// confidence is the model's score for this field when it gave one, else the page's overall confidence.
export type Sourced<T> = { value: T; pageId: string | null; confidence?: number; bbox?: Box | null; quote?: string | null };

export type FactLine = {
  position: number;
  description: string;
  category: LineCategory;
  quantity: number | null;
  ratePaise: number | null;
  amountPaise: number;
  pageId: string | null;
  bbox?: Box | null;
  quote?: string | null;
};

// The merged, claim-level view the rules engine and fraud checks consume.
export type ClaimFacts = {
  claimId: string;
  externalId: string;
  claimType: string;
  network: boolean;
  member: Member | null;
  patientName: Sourced<string | null>;
  admissionDate: Sourced<string | null>;
  dischargeDate: Sourced<string | null>;
  diagnosis: Sourced<string | null>;
  procedure: Sourced<string | null>;
  hospital: Sourced<string | null>;
  billNumber: Sourced<string | null>;
  roomType: Sourced<string | null>;
  roomRatePerDayPaise: Sourced<number | null>;
  printedTotalPaise: Sourced<number | null>;
  lines: FactLine[];
  // Every patient identity seen, per page, for cross-document checks.
  identities: { pageId: string; docType: DocType; name: string | null; age: number | null; gender: string | null }[];
  pages: { pageId: string; docType: DocType; extraction: PageExtraction }[];
  // Pages of the claim with no usable extraction (failed, empty or schema-invalid).
  unreadablePageIds?: string[];
};

export type FraudSignalResult = {
  type: FraudFlag | string;
  severity: "high" | "medium" | "low";
  message: string;
  evidence: Record<string, unknown>;
};

export type Citation = { clause: string; plan: string; text: string };

export type LineDecision = {
  position: number;
  description: string;
  billedPaise: number;
  payablePaise: number;
  reason: string;
  clauses: string[];
};

export const QUERY_CATEGORIES = ["internal_review", "document_deficiency", "system"] as const;
// internal_review: an officer must look (signal, unverified clause answer, core data to confirm).
// document_deficiency: a document or field is missing; the only kind that may produce an external letter.
// system: the claim cannot be priced for a technical or configuration reason (core fault, no ruleset).
export type QueryCategory = (typeof QUERY_CATEGORIES)[number];
export type QueryReason = { category: QueryCategory; message: string };

export type AdjudicationResult = {
  decision: DecisionKind;
  payablePaise: number;
  billedPaise: number;
  lines: LineDecision[];
  // Claim-level adjustments applied after lines (sub-limits, co-pay), in order.
  steps: { label: string; deltaPaise: number; runningPaise: number; clauses: string[] }[];
  citations: Citation[];
  reasons: string[];
  // Informational signals from the engine (low severity): shown to the officer, never a fraud flag.
  notices: FraudSignalResult[];
  // Why the claim is on query, by category; empty when it is not. Absent on results stored before engine 1.2.0.
  queryReasons?: QueryReason[];
  engineVersion: string;
  rulesetVersion: string;
};

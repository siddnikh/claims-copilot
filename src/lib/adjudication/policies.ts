import type { LineCategory } from "@/lib/types";

// Rulesets are data. The engine (engine.ts) only knows the rule SHAPES below; plan parameters, clause
// text, conditions, claim types, sub-limits, waiting periods and co-pay rules all live here.
// Bump RULESET_VERSION on any change so stored adjudications record which rules produced them.
export const RULESET_VERSION = "2026-12-23.2";

export type Clause = { id: string; title: string; text: string };

// Facts a predicate can test. Computed by the engine from ClaimFacts (see engine.ts `buildContext`).
export type PredicateField =
  | "ageAtAdmission" // completed years on the admission date, from DateOfBirth
  | "memberAge" // core system Age (calendar-year difference)
  | "claimType"
  | "network"
  | "plan"
  | "sumInsuredPaise"
  | "stayDays"
  | "billedPaise";

export type Predicate =
  | { always: true }
  | { field: PredicateField; op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte"; value: string | number | boolean }
  | { field: PredicateField; op: "in"; value: (string | number | boolean)[] }
  | { condition: string } // id from Ruleset.conditions, matched against diagnosis and procedure
  | { all: Predicate[] }
  | { any: Predicate[] }
  | { not: Predicate };

// A medical condition or circumstance recognised by deterministic keyword matching. A negated mention
// ("no history of injury") does not count. statedHistory also matches the discharge summary's printed
// accident history (PageExtraction.accident_history), never free-text notes.
export type ConditionDef = { id: string; label: string; patterns: string[]; statedHistory?: boolean };

export type RoomLimit = { kind: "percent_of_sum_insured"; percent: number } | { kind: "fixed"; amountPaise: number };

// payableWhen: an item-level exception from the standard non-medical items annexure (List I, "Sterilized
// Gloves Payable / Unsterilized Gloves not payable"). Only applied when the profile turns item exceptions on.
export type NonPayableItem = { id: string; label: string; patterns: string[]; payableWhen?: { label: string; patterns: string[] } };

// Behaviours where the gold set's conventions and a strict reading of IRDAI rules differ (docs/reviews/legal.md
// F4, F6). GOLD_PROFILE reproduces CLM001-020 exactly and is the default; IRDAI_STRICT_PROFILE is the
// setting for a real deployment.
export type RuleProfile = {
  id: string;
  // F4.1, PPMC Section 2 para 16.3. "remove": a line the extraction labels non_payable that matches no listed
  // item is removed and marked for the officer. "pay_and_check": it is paid, with an officer notice.
  unlistedNonPayable: "remove" | "pay_and_check";
  // F4.3. Whether a capped ICU room triggers the 4.2 proportionate deduction on nursing, doctor and OT lines.
  proportionate: { applyOnIcu: boolean };
  // F4.2. Whether NonPayableItem.payableWhen exceptions apply.
  nonPayables: { itemExceptions: boolean };
  // F6, clause 1.3. cap: payable never exceeds the available sum insured (or the sum insured when the
  // balance is unknown). unknownBalance "query" sends the claim to query when the core gives no balance.
  sumInsured: { cap: boolean; unknownBalance: "assume_sum_insured" | "query" };
};

export const GOLD_PROFILE: RuleProfile = {
  id: "gold",
  unlistedNonPayable: "remove",
  proportionate: { applyOnIcu: true },
  nonPayables: { itemExceptions: false },
  // Every gold payable is below its sum insured, so the cap never fires on CLM001-020.
  sumInsured: { cap: true, unknownBalance: "assume_sum_insured" },
};

export const IRDAI_STRICT_PROFILE: RuleProfile = {
  id: "irdai-strict",
  unlistedNonPayable: "pay_and_check",
  // IRDAI/HLT/REG/CIR/151/06/2020 barred proportionate deduction on ICU; repealed into the 2024 HMC, but most
  // wordings still print the limit.
  proportionate: { applyOnIcu: false },
  nonPayables: { itemExceptions: true },
  // GetPolicy returns no balance, so under this profile every claim queries until the core adapter supplies one.
  sumInsured: { cap: true, unknownBalance: "query" },
};

export const PROFILES: RuleProfile[] = [GOLD_PROFILE, IRDAI_STRICT_PROFILE];

export type ClaimTypeDef = {
  id: string;
  label: string;
  clause: string; // coverage clause cited on every paid line
  aliases: string[]; // claimType strings that map to this type (case-insensitive)
  roomRent: boolean; // whether 4.1/4.2 room capping applies
};

export type ExclusionRule = { id: string; clause: string; label: string; when: Predicate };

export type WaitingPeriodRule = {
  id: string;
  clause: string;
  label: string;
  // Covered from start + period; the anniversary day itself is covered (gold CLM016).
  period: { days: number } | { months: number };
  appliesWhen: Predicate;
  // Evaluated only on waiver-grade evidence (structured fields of pages not flagged for injected instructions).
  // When it is what lets an otherwise barred claim be paid, the engine records an informational notice.
  exemptWhen?: Predicate;
  exemptLabel?: string;
};

export type SubLimitRule = {
  id: string;
  clause: string;
  label: string;
  capPaise: number;
  per: "claim" | "eye";
  when: Predicate;
};

export type CopayRule = { id: string; clause: string; label: string; percent: number; when: Predicate };

export type Ruleset = {
  plan: string; // core system plan code
  planName: string;
  planAliases: string[];
  uin: string;
  version: string;
  clauses: Record<string, Clause>;
  claimTypes: ClaimTypeDef[];
  conditions: ConditionDef[];
  // Text patterns marking a cataract claim as both eyes (sub-limit "per eye" counts 2).
  bilateralPatterns: string[];
  roomRent: {
    limitClause: string;
    proportionateClause: string;
    normal: RoomLimit;
    icu: RoomLimit;
    // Charges reduced in proportion when the room is above the limit. Everything else is not reduced.
    proportionateCategories: LineCategory[];
    roomPatterns: string[]; // descriptions that are room rent even if the category says otherwise
    icuPatterns: string[];
  };
  nonPayables: { clause: string; items: NonPayableItem[] };
  exclusions: ExclusionRule[];
  waitingPeriods: WaitingPeriodRule[];
  subLimits: SubLimitRule[]; // applied in order, after line rules
  copays: CopayRule[]; // applied in order, last
  copayStacking: "sequential" | "additive";
  profile: RuleProfile;
  sumInsuredClause: string;
  decision: {
    // A claim whose only reduction is 5.1 non-payables is "approve" while the non-payable share of billed
    // stays at or below this ratio, else "partial". Gold pins it between 1.54% (CLM017 approve) and
    // 9.12% (CLM002 partial); 5% is the simplest value consistent with all 20 gold claims.
    approveMaxNonPayableRatio: number;
    fraudClause: string;
  };
};

const rupees = (r: number) => r * 100;

// ---------- Shared wording (identical in all three policy files) ----------

const COMMON_CLAUSES: Clause[] = [
  { id: "1.1", title: "Hospitalisation", text: "Hospitalisation means admission for at least 24 consecutive hours, except day care procedures listed in Annexure II." },
  { id: "1.2", title: "Network hospital", text: "Network hospital means a hospital empanelled with Starr Health." },
  { id: "1.3", title: "Sum insured", text: "Sum insured is the maximum amount payable in a policy year." },
  {
    id: "2.1",
    title: "In-patient treatment",
    text: "In-patient treatment: room rent, nursing, doctor and surgeon fees, OT charges, medicines, implants, consumables and diagnostics incurred during hospitalisation, subject to the limits in Section 4.",
  },
  {
    id: "3.1",
    title: "Initial waiting period",
    text: "Initial waiting period. Expenses for any illness contracted within 30 days of the first policy start date are not payable. This does not apply to accidents.",
  },
  {
    id: "3.2",
    title: "Specific waiting period",
    text: "Specific waiting period. Treatment of cataract, inguinal hernia, knee replacement, hysterectomy and kidney stones is payable only after 24 months of continuous coverage from the first policy start date.",
  },
  {
    id: "4.2",
    title: "Proportionate deduction",
    text: "Proportionate deduction. If the insured stays in a room with rent above the limit in 4.1, room rent is paid up to the limit, and nursing charges, doctor visit charges, surgeon fees, anaesthetist fees and OT charges are paid in the same proportion as the room rent limit bears to the room rent actually charged. Pharmacy, implants, consumables and diagnostics are not reduced.",
  },
  {
    id: "5.1",
    title: "Non-payable items",
    text: "Non-payable items. The following are not payable: admission kit, toiletries, attendant charges, documentation charges, gloves, diet charges for attendant, telephone charges, cosmetic charges.",
  },
  { id: "5.2", title: "Exclusions", text: "Cosmetic treatment, self-inflicted injury and treatment outside India are excluded." },
  {
    id: "7.1",
    title: "Claim documents",
    text: "Submit the final bill, discharge summary, prescriptions, investigation reports and the member ID within 30 days of discharge.",
  },
  { id: "7.2", title: "Further documents", text: "The company may seek further documents." },
  { id: "7.3", title: "Payment", text: "Payment is made within 30 days of the last document." },
  {
    id: "7.4",
    title: "Fraud and misrepresentation",
    text: "Fraud and misrepresentation. Claims supported by duplicate, altered or inconsistent documents will be investigated and may be denied.",
  },
];

// Word boundaries matter: "urs" must not match "ours", "iol" must not match "violence".
const CONDITIONS: ConditionDef[] = [
  { id: "cataract", label: "Cataract", patterns: ["cataract", "phaco", "\\biol\\b", "intra ?ocular lens", "\\bsics\\b", "\\becce\\b", "lens extraction", "\\bh2[56](\\.\\d+)?\\b"] },
  {
    id: "inguinal_hernia",
    label: "Inguinal hernia",
    patterns: ["inguinal", "hernioplasty", "herniorrhaphy", "\\btep\\b repair", "\\btapp\\b", "\\bk40(\\.\\d+)?\\b", "^(?!.*(umbilical|incisional|hiatus|hiatal|ventral|epigastric|femoral)).*\\bhernia\\b"],
  },
  { id: "knee_replacement", label: "Knee replacement", patterns: ["knee replacement", "knee arthroplasty", "arthroplasty (of )?(the )?knee", "\\btkr\\b", "\\btka\\b", "\\bukr\\b", "\\buka\\b"] },
  { id: "hysterectomy", label: "Hysterectomy", patterns: ["hysterectomy", "\\btah\\b", "\\blavh\\b", "\\btlh\\b", "\\bvh\\b bso"] },
  {
    id: "kidney_stones",
    label: "Kidney stones",
    patterns: [
      "kidney stone",
      "renal (stone|calcul)",
      "ureteric (stone|calcul)",
      "ureteral (stone|calcul)",
      "nephrolith",
      "urolith",
      "\\bpcnl\\b",
      "\\burs\\b",
      "\\brirs\\b",
      "\\beswl\\b",
      "lithotripsy",
      "\\bn2[01](\\.\\d+)?\\b",
    ],
  },
  {
    id: "accident",
    label: "Accident",
    // ICD-10 chapter XIX (S00-T88) is injury; discharge summaries record accidents as "History: road traffic accident ... (MLC No.)".
    statedHistory: true,
    patterns: ["accident", "\\brta\\b", "road traffic", "\\bmlc\\b", "medico ?legal", "trauma", "injur", "\\bassault", "fall from", "dog bite", "snake bite", "\\bburns?\\b", "\\b[st]\\d{2}(\\.\\d+)?\\b"],
  },
  { id: "cosmetic_treatment", label: "Cosmetic treatment", patterns: ["cosmetic (surgery|treatment|procedure)", "aesthetic", "rhinoplasty", "liposuction", "abdominoplasty", "botox", "hair transplant", "breast augmentation"] },
  { id: "self_inflicted", label: "Self-inflicted injury", patterns: ["self[ -]?inflicted", "self[ -]?harm", "suicid", "intentional (overdose|self)", "\\bx(6[0-9]|7[0-9]|8[0-4])(\\.\\d+)?\\b"] },
  { id: "outside_india", label: "Treatment outside India", patterns: ["outside india", "treated abroad", "treatment abroad", "overseas"] },
];

const NON_PAYABLES: NonPayableItem[] = [
  // Diet for attendant before attendant charges: the more specific item decides.
  { id: "diet_attendant", label: "diet charges for attendant", patterns: ["diet.*attendant", "attendant.*(diet|food|meal)"] },
  { id: "admission_kit", label: "admission kit", patterns: ["admission (kit|pack)", "welcome kit"] },
  { id: "toiletries", label: "toiletries", patterns: ["toiletr", "toilet kit", "hygiene kit"] },
  { id: "attendant", label: "attendant charges", patterns: ["attendant", "attender"] },
  { id: "documentation", label: "documentation charges", patterns: ["documentation", "medical records? (charges|fee)", "file charges"] },
  {
    id: "gloves",
    label: "gloves",
    patterns: ["\\bgloves?\\b"],
    payableWhen: { label: "sterilised gloves are payable (standard non-medical items list, List I)", patterns: ["^(?!.*\\b(un|non[- ]?)steril).*\\b(steril|surgical)"] },
  },
  { id: "telephone", label: "telephone charges", patterns: ["telephone", "\\bphone charges", "\\bstd\\b.*call", "\\bisd\\b"] },
  { id: "cosmetic", label: "cosmetic charges", patterns: ["cosmetic"] },
];

const INPATIENT: ClaimTypeDef = {
  id: "inpatient",
  label: "In-patient hospitalisation",
  clause: "2.1",
  aliases: ["inpatient", "in-patient", "in_patient", "ipd", "hospitalisation", "hospitalization", "cashless", "reimbursement"],
  roomRent: true,
};

type PlanParams = {
  plan: string;
  planName: string;
  planAliases: string[];
  uin: string;
  roomNormal: RoomLimit;
  roomIcu: RoomLimit;
  roomClauseText: string;
  cataractCapPaise: number;
  cataractClauseText: string;
  copayClauseText: string;
  copays: CopayRule[];
};

function makeRuleset(p: PlanParams): Ruleset {
  const clauses: Clause[] = [
    ...COMMON_CLAUSES,
    { id: "4.1", title: "Room rent limit", text: p.roomClauseText },
    { id: "4.3", title: "Cataract sub-limit", text: p.cataractClauseText },
    { id: "6.1", title: "Co-payment", text: p.copayClauseText },
  ].sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  return {
    plan: p.plan,
    planName: p.planName,
    planAliases: p.planAliases,
    uin: p.uin,
    version: `${p.plan}@${RULESET_VERSION}`,
    clauses: Object.fromEntries(clauses.map((c) => [c.id, c])),
    claimTypes: [INPATIENT],
    conditions: CONDITIONS,
    bilateralPatterns: ["bilateral", "both eyes", "\\bou\\b"],
    roomRent: {
      limitClause: "4.1",
      proportionateClause: "4.2",
      normal: p.roomNormal,
      icu: p.roomIcu,
      proportionateCategories: ["nursing", "doctor", "surgeon", "anaesthetist", "ot"],
      roomPatterns: ["room rent", "room charges", "bed charges", "ward charges", "\\bicu\\b.*(rent|charges)"],
      icuPatterns: ["\\bicu\\b", "\\biccu\\b", "\\bnicu\\b", "\\bpicu\\b", "\\bccu\\b", "\\bhdu\\b", "intensive care", "critical care"],
    },
    nonPayables: { clause: "5.1", items: NON_PAYABLES },
    exclusions: [
      { id: "cosmetic_treatment", clause: "5.2", label: "Cosmetic treatment is excluded", when: { condition: "cosmetic_treatment" } },
      { id: "self_inflicted", clause: "5.2", label: "Self-inflicted injury is excluded", when: { condition: "self_inflicted" } },
      { id: "outside_india", clause: "5.2", label: "Treatment outside India is excluded", when: { condition: "outside_india" } },
    ],
    waitingPeriods: [
      {
        id: "initial_30_days",
        clause: "3.1",
        label: "Initial waiting period of 30 days",
        period: { days: 30 },
        appliesWhen: { always: true },
        exemptWhen: { condition: "accident" },
        exemptLabel: "Accident exemption",
      },
      {
        id: "specific_24_months",
        clause: "3.2",
        label: "Specific waiting period of 24 months",
        period: { months: 24 },
        appliesWhen: {
          any: [{ condition: "cataract" }, { condition: "inguinal_hernia" }, { condition: "knee_replacement" }, { condition: "hysterectomy" }, { condition: "kidney_stones" }],
        },
      },
    ],
    subLimits: [{ id: "cataract", clause: "4.3", label: "Cataract sub-limit", capPaise: p.cataractCapPaise, per: "eye", when: { condition: "cataract" } }],
    copays: p.copays,
    copayStacking: "sequential",
    profile: GOLD_PROFILE,
    sumInsuredClause: "1.3",
    decision: { approveMaxNonPayableRatio: 0.05, fraudClause: "7.4" },
  };
}

export const SMART: Ruleset = makeRuleset({
  plan: "SMART",
  planName: "Starr Smart Health",
  planAliases: ["smart", "starr smart health", "smart health"],
  uin: "STHHLIP26001V05",
  roomNormal: { kind: "percent_of_sum_insured", percent: 1 },
  roomIcu: { kind: "percent_of_sum_insured", percent: 2 },
  roomClauseText: "Room rent limit. Room rent is payable up to 1% of the sum insured per day for a normal room and 2% of the sum insured per day for ICU.",
  cataractCapPaise: rupees(40_000),
  cataractClauseText: "Cataract sub-limit. Cataract surgery is paid up to INR 40,000 per eye, inclusive of all charges, after other deductions.",
  copayClauseText: "A co-payment of 10% applies when the insured person is aged 61 or above at admission, after all other deductions and sub-limits.",
  copays: [{ id: "age_61_plus", clause: "6.1", label: "Co-pay 10% (age 61 or above at admission)", percent: 10, when: { field: "ageAtAdmission", op: "gte", value: 61 } }],
});

export const FAMILY: Ruleset = makeRuleset({
  plan: "FAMILY",
  planName: "Starr Family Floater",
  planAliases: ["family", "starr family floater", "family floater"],
  uin: "STHHLIP26001V06",
  roomNormal: { kind: "fixed", amountPaise: rupees(6_000) },
  roomIcu: { kind: "fixed", amountPaise: rupees(12_000) },
  roomClauseText: "Room rent limit. Room rent is payable up to INR 6,000 per day for a normal room and INR 12,000 per day for ICU.",
  cataractCapPaise: rupees(35_000),
  cataractClauseText: "Cataract sub-limit. Cataract surgery is paid up to INR 35,000 per eye, inclusive of all charges, after other deductions.",
  copayClauseText: "No co-payment applies.",
  copays: [],
});

export const SENIOR: Ruleset = makeRuleset({
  plan: "SENIOR",
  planName: "Starr Senior Care",
  planAliases: ["senior", "starr senior care", "senior care"],
  uin: "STHHLIP26001V06",
  roomNormal: { kind: "fixed", amountPaise: rupees(5_000) },
  roomIcu: { kind: "fixed", amountPaise: rupees(10_000) },
  roomClauseText: "Room rent limit. Room rent is payable up to INR 5,000 per day for a normal room and INR 10,000 per day for ICU.",
  cataractCapPaise: rupees(30_000),
  cataractClauseText: "Cataract sub-limit. Cataract surgery is paid up to INR 30,000 per eye, inclusive of all charges, after other deductions.",
  copayClauseText: "A co-payment of 20% applies to every admissible claim, after all other deductions and sub-limits.",
  copays: [{ id: "all_claims", clause: "6.1", label: "Co-pay 20%", percent: 20, when: { always: true } }],
});

export const RULESETS: Ruleset[] = [SMART, FAMILY, SENIOR];

// A non-default profile is part of the version, so stored adjudications record which settings produced them.
export function withProfile(ruleset: Ruleset, profile: RuleProfile): Ruleset {
  const base = ruleset.version.split("+")[0];
  return { ...ruleset, profile, version: profile.id === GOLD_PROFILE.id ? base : `${base}+${profile.id}` };
}

export function rulesetForPlan(plan: string | null | undefined, profile: RuleProfile = GOLD_PROFILE): Ruleset | null {
  const key = (plan ?? "").trim().toLowerCase();
  if (!key) return null;
  const ruleset = RULESETS.find((r) => r.plan.toLowerCase() === key || r.planAliases.includes(key));
  return ruleset ? withProfile(ruleset, profile) : null;
}

import type { AdjudicationResult, Citation, ClaimFacts, DecisionKind, FactLine, FraudSignalResult, LineDecision, QueryCategory, QueryReason } from "@/lib/types";
import {
  addDays,
  addMonths,
  ageInCompletedYears,
  type CalendarDate,
  compareDates,
  dedupeBillPages,
  matchesAny,
  nightsBetween,
  parseDate,
  rupeesText,
  scaleToRupeePaise,
  sumPaise,
  toIsoDate,
} from "@/lib/claim-utils";
import type { ClaimTypeDef, Predicate, RoomLimit, Ruleset } from "./policies";
import { verifyInterpretation, type ClauseInterpretation } from "./clause-reasoning";

export const ENGINE_VERSION = "1.2.0";

// Page and clause-reasoning confidence below this sends the claim to query instead of trusting the model.
export const MIN_MODEL_CONFIDENCE = 0.7;

export type DecidedBy = "keyword_rule" | "extraction_category" | "clause_reasoning" | "billing_rule";

export type EngineLineDecision = LineDecision & {
  category: FactLine["category"];
  decidedBy: DecidedBy;
};

export type EngineOptions = {
  // Answers from clause-reasoning.ts, keyed by line position. Verified against clause text before use.
  lineInterpretations?: Map<number, ClauseInterpretation>;
  diagnosisInterpretation?: ClauseInterpretation | null;
};

export type EngineResult = Omit<AdjudicationResult, "lines" | "queryReasons"> & { lines: EngineLineDecision[]; queryReasons: QueryReason[] };

type Ctx = {
  ruleset: Ruleset;
  claimType: ClaimTypeDef | null;
  admission: CalendarDate | null;
  ageAtAdmission: number | null;
  stayDays: number | null;
  billedPaise: number;
  conditions: Set<string>;
  // Conditions affirmed by sources that may waive a rule: no notes, nothing from instruction-flagged pages.
  waiverEvidence: Map<string, ConditionSource>;
  conditionText: string;
  // Clauses a verified diagnosis interpretation says apply (waiting period, sub-limit, exclusion).
  forcedClauses: Set<string>;
  facts: ClaimFacts;
};

// ---------- Predicates ----------

function fieldValue(field: string, ctx: Ctx): string | number | boolean | null {
  switch (field) {
    case "ageAtAdmission":
      return ctx.ageAtAdmission;
    case "memberAge":
      return ctx.facts.member?.age ?? null;
    case "claimType":
      return ctx.claimType?.id ?? null;
    case "network":
      return ctx.facts.network;
    case "plan":
      return ctx.ruleset.plan;
    case "sumInsuredPaise":
      return ctx.facts.member && ctx.facts.member.sumInsuredPaise > 0 ? ctx.facts.member.sumInsuredPaise : null;
    case "stayDays":
      return ctx.stayDays;
    case "billedPaise":
      return ctx.billedPaise;
    default:
      return null;
  }
}

export function evaluatePredicate(p: Predicate, ctx: Ctx): boolean {
  if ("always" in p) return p.always;
  if ("all" in p) return p.all.every((q) => evaluatePredicate(q, ctx));
  if ("any" in p) return p.any.some((q) => evaluatePredicate(q, ctx));
  if ("not" in p) return !evaluatePredicate(p.not, ctx);
  if ("condition" in p) return ctx.conditions.has(p.condition);
  const v = fieldValue(p.field, ctx);
  if (v === null) return false;
  switch (p.op) {
    case "eq":
      return v === p.value;
    case "neq":
      return v !== p.value;
    case "in":
      return p.value.includes(v);
    case "gt":
      return typeof v === "number" && v > (p.value as number);
    case "gte":
      return typeof v === "number" && v >= (p.value as number);
    case "lt":
      return typeof v === "number" && v < (p.value as number);
    case "lte":
      return typeof v === "number" && v <= (p.value as number);
  }
}

// ---------- Context ----------

type ConditionSource = { pageId: string | null; field: "diagnosis" | "procedure" | "accident_history"; text: string };

// Only structured fields: model notes are free text a page can steer, so they never decide money.
function conditionSources(facts: ClaimFacts): ConditionSource[] {
  const out: ConditionSource[] = [];
  const add = (pageId: string | null, field: ConditionSource["field"], text: string | null | undefined) => {
    if (text) out.push({ pageId, field, text });
  };
  add(facts.diagnosis.pageId, "diagnosis", facts.diagnosis.value);
  add(facts.procedure.pageId, "procedure", facts.procedure.value);
  for (const p of facts.pages) {
    add(p.pageId, "diagnosis", p.extraction.diagnosis);
    add(p.pageId, "procedure", p.extraction.procedure);
    const history = p.extraction.accident_history;
    if (p.docType === "discharge" && history?.stated) add(p.pageId, "accident_history", history.quote);
  }
  return out;
}

function predicateConditions(p: Predicate): string[] {
  if ("condition" in p) return [p.condition];
  if ("all" in p) return p.all.flatMap(predicateConditions);
  if ("any" in p) return p.any.flatMap(predicateConditions);
  if ("not" in p) return predicateConditions(p.not);
  return [];
}

const NEGATION_BEFORE = /\b(no|nil|not|non|denies|denied|without|negative for|absence of|free of)\b/i;
const NEGATION_AFTER = /^\W*(?:\w+\W+){0,2}?(ruled out|excluded|absent|not (seen|present|noted|found))\b/i;
const CLAUSE_BREAK = /[.;:\n]|\bbut\b/i;

// A keyword match counts unless the same clause negates it ("No history of trauma or injury", "fracture ruled out").
export function matchesAffirmed(text: string, patterns: readonly string[]): boolean {
  for (const p of patterns) {
    for (const m of text.matchAll(new RegExp(p, "gi"))) {
      const before = text.slice(0, m.index).split(CLAUSE_BREAK).at(-1) ?? "";
      const after = text.slice(m.index + m[0].length).split(CLAUSE_BREAK)[0];
      const window = before.trim().split(/\s+/).slice(-6).join(" ");
      if (!NEGATION_BEFORE.test(window) && !NEGATION_AFTER.test(after)) return true;
    }
  }
  return false;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

// Signals about the extraction itself. Each is high severity, so the claim goes to query with the payable as a suggestion.
export function extractionTrustSignals(facts: ClaimFacts): FraudSignalResult[] {
  const signals: FraudSignalResult[] = [];
  const unreadable = facts.unreadablePageIds ?? [];
  if (unreadable.length) {
    signals.push({
      type: "page_unreadable",
      severity: "high",
      message: `${unreadable.length} ${plural(unreadable.length, "page", "pages")} could not be read; officer to review before deciding`,
      evidence: { pageIds: unreadable },
    });
  }
  const injected = facts.pages.filter((p) => p.extraction.contains_instructions);
  if (injected.length) {
    signals.push({
      type: "prompt_injection",
      severity: "high",
      message: `${injected.length} ${plural(injected.length, "page contains", "pages contain")} text addressed to an automated reader; officer to review`,
      evidence: { pages: injected.map((p) => ({ pageId: p.pageId, quote: p.extraction.instructions_quote })) },
    });
  }
  const unsure = facts.pages.filter((p) => p.docType === "bill" && p.extraction.confidence < MIN_MODEL_CONFIDENCE);
  if (unsure.length) {
    signals.push({
      type: "low_confidence",
      severity: "high",
      message: `${unsure.length} bill ${plural(unsure.length, "page was", "pages were")} read with confidence below ${MIN_MODEL_CONFIDENCE}; officer to confirm the amounts`,
      evidence: { pages: unsure.map((p) => ({ pageId: p.pageId, confidence: p.extraction.confidence })) },
    });
  }
  return signals;
}

function resolveClaimType(ruleset: Ruleset, claimType: string): ClaimTypeDef | null {
  const key = (claimType || "inpatient").trim().toLowerCase();
  return ruleset.claimTypes.find((t) => t.id === key || t.aliases.includes(key)) ?? null;
}

// Age at admission is completed years from DateOfBirth to the admission date ("aged 61 or above at
// admission", clause 6.1). Gold does not pin this down: no Smart claim in CLM001-020 is near 61 (the oldest
// is CLM016 at 59), and CLM002 shows documents and the core `Age` use the calendar-year difference
// (41 printed vs 40 completed). Completed years is the literal reading; the core Age is only a fallback.
export function ageAtAdmission(facts: ClaimFacts, admission: CalendarDate | null): number | null {
  const dob = parseDate(facts.member?.dateOfBirth);
  if (dob && admission) return ageInCompletedYears(dob, admission);
  return facts.member?.age ?? null;
}

function buildContext(facts: ClaimFacts, ruleset: Ruleset, billed: number, forcedClauses: Set<string>): Ctx {
  const admission = parseDate(facts.admissionDate.value);
  const discharge = parseDate(facts.dischargeDate.value);
  const sources = conditionSources(facts);
  const flagged = new Set(facts.pages.filter((p) => p.extraction.contains_instructions).map((p) => p.pageId));
  const conditions = new Set<string>();
  const waiverEvidence = new Map<string, ConditionSource>();
  for (const c of ruleset.conditions) {
    for (const src of sources) {
      if (src.field === "accident_history" && !c.statedHistory) continue;
      if (!matchesAffirmed(src.text, c.patterns)) continue;
      conditions.add(c.id);
      if (!(src.pageId && flagged.has(src.pageId))) {
        waiverEvidence.set(c.id, src);
        break;
      }
    }
  }
  const text = sources.filter((s) => s.field !== "accident_history").map((s) => s.text).join(" \n ");
  return {
    ruleset,
    facts,
    claimType: resolveClaimType(ruleset, facts.claimType),
    admission,
    ageAtAdmission: ageAtAdmission(facts, admission),
    stayDays: admission && discharge ? nightsBetween(admission, discharge) : null,
    billedPaise: billed,
    conditions,
    waiverEvidence,
    conditionText: text,
    forcedClauses,
  };
}

// ---------- Helpers ----------

// null when the limit is a share of a sum insured the core did not supply.
function limitPaise(limit: RoomLimit, sumInsuredPaise: number | null): number | null {
  if (limit.kind === "fixed") return limit.amountPaise;
  return sumInsuredPaise === null ? null : Math.round((sumInsuredPaise * limit.percent) / 100);
}

const pct = (percent: number) => BigInt(Math.round(percent * 100));

function emptyResult(facts: ClaimFacts, ruleset: Ruleset | null, decision: DecisionKind, queryReasons: QueryReason[]): EngineResult {
  const deduped = dedupeBillPages(facts);
  const billed = sumPaise(deduped.lines);
  return {
    decision,
    payablePaise: 0,
    billedPaise: billed,
    lines: facts.lines.map((l) => ({
      position: l.position,
      description: l.description,
      category: l.category,
      billedPaise: l.amountPaise,
      payablePaise: 0,
      reason: "Not adjudicated: claim needs officer review",
      clauses: [],
      decidedBy: "billing_rule",
    })),
    steps: [],
    citations: [],
    reasons: queryReasons.map((q) => q.message),
    notices: [],
    queryReasons,
    engineVersion: ENGINE_VERSION,
    rulesetVersion: ruleset?.version ?? "none",
  };
}

// Result for a claim the engine cannot price (no member record, no ruleset for the plan): sent to query.
export function unadjudicable(facts: ClaimFacts, reason: string, ruleset: Ruleset | null = null, category: QueryCategory = "system"): EngineResult {
  return emptyResult(facts, ruleset, "query", [{ category, message: reason }]);
}

// ---------- Engine ----------

type Barred = { clause: string; label: string };

export function adjudicateFacts(facts: ClaimFacts, fraudSignals: FraudSignalResult[], ruleset: Ruleset, options: EngineOptions = {}): EngineResult {
  if (!facts.member) return unadjudicable(facts, "Member record not available from the core system", ruleset);
  // Callers may already include these; duplicate messages collapse in the reasons below.
  const fraud = [...fraudSignals, ...extractionTrustSignals(facts)];

  const queryReasons: QueryReason[] = [];
  const review = (message: string) => queryReasons.push({ category: "internal_review", message });
  const profile = ruleset.profile;
  const notices: FraudSignalResult[] = [];
  const usedClauses = new Set<string>();

  // Verified diagnosis interpretation can only add clauses that already exist in this ruleset.
  const forced = new Set<string>();
  if (options.diagnosisInterpretation) {
    const check = verifyInterpretation(options.diagnosisInterpretation, ruleset.clauses);
    if (check.ok) forced.add(check.clause.id);
    else review(check.reason);
  }

  // 1. Billed = sum of lines, duplicated bill pages counted once.
  const deduped = dedupeBillPages(facts);
  const duplicateOf = new Map<number, { original: number; pageId: string }>();
  for (const d of deduped.duplicates) for (const [dup, orig] of d.linePositions) duplicateOf.set(dup, { original: orig, pageId: d.duplicateOfPageId });
  const billed = sumPaise(deduped.lines);

  const ctx = buildContext(facts, ruleset, billed, forced);
  if (!ctx.claimType) return unadjudicable(facts, `Claim type "${facts.claimType}" is not configured for ${ruleset.planName}`, ruleset);
  if (billed <= 0) return unadjudicable(facts, "No bill line items found", ruleset, "document_deficiency");
  const coverage = ctx.claimType.clause;

  const lines: EngineLineDecision[] = [];
  const decided = new Map<number, EngineLineDecision>();
  const put = (d: EngineLineDecision) => {
    lines.push(d);
    decided.set(d.position, d);
  };

  // 2. Non-payables first (5.1): keyword rules decide; extraction category and clause reasoning are fallbacks.
  const np = ruleset.nonPayables;
  const remaining: FactLine[] = [];
  const checkPositions = new Set<number>();
  for (const line of facts.lines) {
    const dup = duplicateOf.get(line.position);
    if (dup) {
      put({
        position: line.position,
        description: line.description,
        category: line.category,
        billedPaise: 0,
        payablePaise: 0,
        reason: `Duplicate of line ${dup.original} (same bill submitted twice, page ${dup.pageId}); ₹${rupeesText(line.amountPaise)} counted once`,
        clauses: [ruleset.decision.fraudClause],
        decidedBy: "billing_rule",
      });
      continue;
    }
    const item = np.items.find((i) => matchesAny(line.description, i.patterns));
    if (item?.payableWhen && profile.nonPayables.itemExceptions && matchesAny(line.description, item.payableWhen.patterns)) {
      put({
        position: line.position,
        description: line.description,
        category: line.category,
        billedPaise: line.amountPaise,
        payablePaise: line.amountPaise,
        reason: `Paid in full: listed as ${item.label} under clause ${np.clause}, but ${item.payableWhen.label}`,
        clauses: [coverage, np.clause],
        decidedBy: "keyword_rule",
      });
      continue;
    }
    if (item) {
      const overridden = line.category !== "non_payable" ? ` (rule overrides extraction category "${line.category}")` : "";
      put({
        position: line.position,
        description: line.description,
        category: line.category,
        billedPaise: line.amountPaise,
        payablePaise: 0,
        reason: `Non-payable: ${item.label} (clause ${np.clause}), matched by keyword rule${overridden}`,
        clauses: [np.clause],
        decidedBy: "keyword_rule",
      });
      continue;
    }
    const interp = options.lineInterpretations?.get(line.position);
    if (interp && (line.category === "non_payable" || line.category === "other")) {
      const check = verifyInterpretation(interp, ruleset.clauses);
      if (!check.ok) {
        review(`Line ${line.position} "${line.description}": ${check.reason}`);
      } else if (!(interp.confidence >= MIN_MODEL_CONFIDENCE)) {
        review(`Line ${line.position} "${line.description}": clause reasoning confidence ${interp.confidence} is below ${MIN_MODEL_CONFIDENCE}; officer to confirm`);
      } else if (interp.verdict === "non_payable") {
        put({
          position: line.position,
          description: line.description,
          category: line.category,
          billedPaise: line.amountPaise,
          payablePaise: 0,
          reason: `Non-payable under clause ${check.clause.id}: "${interp.citation}"`,
          clauses: [check.clause.id],
          decidedBy: "clause_reasoning",
        });
        continue;
      } else if (interp.verdict === "payable" && line.category === "non_payable" && profile.unlistedNonPayable === "remove") {
        // A model verdict may lower or hold the payable, never raise it: the line stays out until an officer confirms.
        review(`Line ${line.position} "${line.description}": clause reasoning says payable under clause ${check.clause.id}; held as non-payable until an officer confirms`);
      }
    }
    if (line.category === "non_payable" && profile.unlistedNonPayable === "pay_and_check") {
      checkPositions.add(line.position);
      notices.push({
        type: "possible_non_payable",
        severity: "low",
        message: `Line ${line.position} "${line.description}" was classified non-payable by extraction but matches no item listed in clause ${np.clause}; paid, officer to check`,
        evidence: { position: line.position, description: line.description, amountPaise: line.amountPaise, pageId: line.pageId },
      });
    } else if (line.category === "non_payable") {
      put({
        position: line.position,
        description: line.description,
        category: line.category,
        billedPaise: line.amountPaise,
        payablePaise: 0,
        reason: `Non-payable (clause ${np.clause}): classified by extraction, not matched to a listed item; officer to confirm`,
        clauses: [np.clause],
        decidedBy: "extraction_category",
      });
      continue;
    }
    remaining.push(line);
  }

  // 3. Room rent cap (4.1) and proportionate deduction (4.2).
  const rr = ruleset.roomRent;
  // A missing SumInsured arrives as 0; pricing against 0 would cap every Smart room at nothing.
  const sumInsured = facts.member.sumInsuredPaise > 0 ? facts.member.sumInsuredPaise : null;
  if (sumInsured === null) queryReasons.push({ category: "system", message: "Sum insured not available from the core system" });
  const isRoom = (l: FactLine) => l.category === "room_rent" || l.category === "icu" || matchesAny(l.description, rr.roomPatterns) !== null;
  const roomLines = ctx.claimType.roomRent ? remaining.filter(isRoom) : [];
  const singleRoomLine = roomLines.length === 1;
  const roomTypeIsIcu = matchesAny(facts.roomType.value ?? "", rr.icuPatterns) !== null;
  type RoomCalc = { line: FactLine; payable: number; capped: boolean; rate: number | null; limit: number | null; days: number | null; icu: boolean };
  const roomCalcs: RoomCalc[] = roomLines.map((line) => {
    const icu = line.category === "icu" || matchesAny(line.description, rr.icuPatterns) !== null || (singleRoomLine && roomTypeIsIcu);
    const limit = limitPaise(icu ? rr.icu : rr.normal, sumInsured);
    const qty = line.quantity && line.quantity > 0 ? line.quantity : null;
    const rate =
      line.ratePaise ?? (qty ? Math.round(line.amountPaise / qty) : null) ?? (singleRoomLine ? facts.roomRatePerDayPaise.value : null) ?? null;
    const days = qty ?? (rate ? line.amountPaise / rate : null) ?? (ctx.stayDays && ctx.stayDays > 0 ? ctx.stayDays : null);
    const capped = limit !== null && rate !== null && days !== null && rate > limit;
    const payable = capped ? Math.min(line.amountPaise, Math.round((limit as number) * (days as number))) : line.amountPaise;
    return { line, payable, capped, rate, limit, days, icu };
  });
  const anyCapped = roomCalcs.some((r) => r.capped);
  const propBasis = profile.proportionate.applyOnIcu ? roomCalcs : roomCalcs.filter((r) => !r.icu);
  const prorate = propBasis.some((r) => r.capped);
  let propNum = BigInt(1);
  let propDen = BigInt(1);
  if (prorate) {
    if (singleRoomLine && roomCalcs[0].rate) {
      // Per-day rate ratio limit/charged (gold CLM003, 005, 008, 010, 015, 016, 019).
      propNum = BigInt(roomCalcs[0].limit as number);
      propDen = BigInt(roomCalcs[0].rate);
    } else {
      propNum = BigInt(propBasis.reduce((s, r) => s + r.payable, 0));
      propDen = BigInt(propBasis.reduce((s, r) => s + r.line.amountPaise, 0));
    }
  }
  const ratioText = `${rupeesText(Number(propNum))}/${rupeesText(Number(propDen))}`;

  for (const calc of roomCalcs) {
    const { line } = calc;
    const kind = calc.icu ? "ICU" : "normal room";
    let reason: string;
    let clauses = [coverage];
    if (calc.capped) {
      reason = `Room rent capped at ₹${rupeesText(calc.limit as number)}/day (${kind} limit) × ${calc.days} day(s); charged ₹${rupeesText(calc.rate as number)}/day (clause ${rr.limitClause})`;
      clauses = [rr.limitClause];
    } else if (calc.limit === null) {
      reason = `Paid in full: sum insured not available, so the ${kind} limit (a share of the sum insured, clause ${rr.limitClause}) was not applied; officer to confirm`;
    } else if (calc.rate === null) {
      reason = `Paid in full: room rate per day not found, ${kind} limit ₹${rupeesText(calc.limit)}/day not applied`;
    } else {
      reason = `Paid in full: ₹${rupeesText(calc.rate)}/day is within the ${kind} limit of ₹${rupeesText(calc.limit)}/day (clause ${rr.limitClause})`;
      clauses = [coverage, rr.limitClause];
    }
    put({ position: line.position, description: line.description, category: line.category, billedPaise: line.amountPaise, payablePaise: calc.payable, reason, clauses, decidedBy: line.category === "room_rent" || line.category === "icu" ? "extraction_category" : "keyword_rule" });
  }
  const roomPositions = new Set(roomLines.map((l) => l.position));
  for (const line of remaining) {
    if (roomPositions.has(line.position)) continue;
    const base = { position: line.position, description: line.description, category: line.category, billedPaise: line.amountPaise, decidedBy: "extraction_category" as const };
    if (prorate && rr.proportionateCategories.includes(line.category)) {
      put({
        ...base,
        payablePaise: scaleToRupeePaise(line.amountPaise, propNum, propDen),
        reason: `Paid at ${ratioText} of charged amount because room rent is above the limit, rounded to the rupee (clause ${rr.proportionateClause})`,
        clauses: [rr.proportionateClause],
      });
    } else if (anyCapped && !prorate && rr.proportionateCategories.includes(line.category)) {
      put({ ...base, payablePaise: line.amountPaise, reason: `Paid in full: the ICU room is above its limit, but the ruleset does not apply proportionate deduction (clause ${rr.proportionateClause}) to ICU stays`, clauses: [coverage, rr.proportionateClause] });
    } else if (checkPositions.has(line.position)) {
      put({ ...base, payablePaise: line.amountPaise, reason: `Paid in full (clause ${coverage}): classified non-payable by extraction, but not an item listed in clause ${np.clause}; officer to check`, clauses: [coverage, np.clause] });
    } else if (anyCapped) {
      put({ ...base, payablePaise: line.amountPaise, reason: `Paid in full: ${line.category} is not reduced under clause ${rr.proportionateClause}`, clauses: [coverage, rr.proportionateClause] });
    } else {
      put({ ...base, payablePaise: line.amountPaise, reason: `Paid in full (clause ${coverage})`, clauses: [coverage] });
    }
  }

  lines.sort((a, b) => a.position - b.position);
  for (const l of lines) l.clauses.forEach((c) => usedClauses.add(c));

  const npTotal = lines.filter((l) => l.payablePaise === 0 && l.billedPaise > 0 && l.clauses.includes(np.clause)).reduce((s, l) => s + l.billedPaise, 0);
  const roomDelta = roomCalcs.reduce((s, r) => s + (r.line.amountPaise - r.payable), 0);
  const propLines = lines.filter((l) => l.clauses.includes(rr.proportionateClause) && l.payablePaise !== l.billedPaise);
  const propDelta = propLines.reduce((s, l) => s + (l.billedPaise - l.payablePaise), 0);

  const steps: AdjudicationResult["steps"] = [];
  let running = billed;
  const step = (label: string, delta: number, clauses: string[]) => {
    running += delta;
    steps.push({ label, deltaPaise: delta, runningPaise: running, clauses });
    clauses.forEach((c) => usedClauses.add(c));
  };
  if (npTotal > 0) step(`Non-payable items removed (clause ${np.clause})`, -npTotal, [np.clause]);
  if (roomDelta > 0) step(`Room rent capped at the plan limit (clause ${rr.limitClause})`, -roomDelta, [rr.limitClause]);
  if (propDelta > 0) step(`Proportionate deduction on nursing, doctor, surgeon, anaesthetist and OT (clause ${rr.proportionateClause})`, -propDelta, [rr.proportionateClause]);
  const lineAdmissible = running;
  if (lineAdmissible !== sumPaise(lines.map((l) => ({ amountPaise: l.payablePaise })))) throw new Error("engine invariant: line payables do not reconcile with steps");

  const reasons: string[] = [];

  // 4. Exclusions (5.2) and waiting periods (3.x): nothing payable.
  let barred: Barred | null = null;
  for (const ex of ruleset.exclusions) {
    if (evaluatePredicate(ex.when, ctx) || (forced.has(ex.clause) && options.diagnosisInterpretation?.verdict === "excluded")) {
      barred = { clause: ex.clause, label: ex.label };
      break;
    }
  }
  if (!barred) {
    if (!ctx.admission) {
      queryReasons.push({ category: "document_deficiency", message: "Admission date not found; waiting periods and age at admission cannot be checked" });
    } else {
      const start = parseDate(facts.member.firstPolicyStartDate);
      for (const wp of ruleset.waitingPeriods) {
        const applies = evaluatePredicate(wp.appliesWhen, ctx) || (forced.has(wp.clause) && options.diagnosisInterpretation?.verdict === "waiting_period");
        if (!applies) continue;
        if (!start) {
          review(`First policy start date not available; ${wp.label.toLowerCase()} (clause ${wp.clause}) cannot be checked`);
          continue;
        }
        const coveredFrom = "days" in wp.period ? addDays(start, wp.period.days) : addMonths(start, wp.period.months);
        if (compareDates(ctx.admission, coveredFrom) < 0) {
          const exempt = wp.exemptWhen && evaluatePredicate(wp.exemptWhen, { ...ctx, conditions: new Set(ctx.waiverEvidence.keys()) });
          if (exempt) {
            const condition = predicateConditions(wp.exemptWhen!).find((c) => ctx.waiverEvidence.has(c));
            const evidence = condition ? ctx.waiverEvidence.get(condition)! : null;
            notices.push({
              type: "exemption_applied",
              severity: "low",
              message: `${wp.exemptLabel ?? "Exemption"} applied (clause ${wp.clause})`,
              evidence: { condition, pageId: evidence?.pageId ?? null, field: evidence?.field ?? null, text: evidence?.text ?? null, admitted: toIsoDate(ctx.admission), coveredFrom: toIsoDate(coveredFrom) },
            });
            usedClauses.add(wp.clause);
            continue;
          }
          barred = { clause: wp.clause, label: `${wp.label}: admitted ${toIsoDate(ctx.admission)}, covered from ${toIsoDate(coveredFrom)}` };
          break;
        }
      }
    }
  }
  if (barred) {
    for (const l of lines) {
      if (l.payablePaise === 0) continue;
      l.payablePaise = 0;
      l.reason = `Not payable: ${barred.label} (clause ${barred.clause})`;
      l.clauses = [barred.clause];
    }
    step(`Not payable: ${barred.label} (clause ${barred.clause})`, -running, [barred.clause]);
    reasons.push(`${barred.label} (clause ${barred.clause})`);
  }

  // 5. Sub-limits after all line deductions (4.3).
  let subLimitDelta = 0;
  for (const sl of ruleset.subLimits) {
    if (running <= 0) break;
    const applies = evaluatePredicate(sl.when, ctx) || (forced.has(sl.clause) && options.diagnosisInterpretation?.verdict === "sub_limit");
    if (!applies) continue;
    const units = sl.per === "eye" && matchesAffirmed(ctx.conditionText, ruleset.bilateralPatterns) ? 2 : 1;
    const cap = sl.capPaise * units;
    if (running > cap) {
      const capText = units > 1 ? `INR ${rupeesText(cap)} (${units} eyes × ${rupeesText(sl.capPaise)})` : `INR ${rupeesText(cap)}`;
      subLimitDelta += running - cap;
      step(`${sl.label} ${capText} (clause ${sl.clause})`, cap - running, [sl.clause]);
      reasons.push(`${sl.label} ${capText} (clause ${sl.clause})`);
    }
  }

  // 6. Co-pay last (6.1).
  let copayDelta = 0;
  const copayBase = running;
  for (const cp of ruleset.copays) {
    if (running <= 0) break;
    if (!evaluatePredicate(cp.when, ctx)) continue;
    const base = ruleset.copayStacking === "additive" ? copayBase : running;
    const delta = scaleToRupeePaise(base, pct(cp.percent), BigInt(10_000));
    if (delta <= 0) continue;
    copayDelta += delta;
    step(`${cp.label} (clause ${cp.clause})`, -delta, [cp.clause]);
    reasons.push(`Co-pay ${cp.percent}% (clause ${cp.clause})`);
  }
  // 7. Sum insured (1.3): never pay more than is left of the sum insured for the policy year.
  let sumInsuredDelta = 0;
  const siRule = profile.sumInsured;
  if (siRule.cap) {
    const available = facts.member.availableSumInsuredPaise ?? null;
    const limit = available ?? sumInsured;
    if (available === null && siRule.unknownBalance === "query") {
      review(`Sum insured still available this policy year is not known from the core system; officer to confirm the balance before paying (clause ${ruleset.sumInsuredClause})`);
    }
    if (limit !== null && running > limit) {
      sumInsuredDelta = running - limit;
      const label = `${available === null ? "Capped at the sum insured" : "Capped at the sum insured still available"} INR ${rupeesText(limit)} (clause ${ruleset.sumInsuredClause})`;
      step(label, -sumInsuredDelta, [ruleset.sumInsuredClause]);
      reasons.push(label);
    }
  }
  const payable = Math.max(0, running);

  // 8. Decision.
  const fraudQuery = fraud.filter((f) => f.severity === "high");
  const fraudReasons = [...new Set(fraudQuery.map((f) => f.message))];
  if (fraudQuery.length) usedClauses.add(ruleset.decision.fraudClause);
  if (!barred && subLimitDelta === 0 && copayDelta === 0 && sumInsuredDelta === 0) reasons.push("Payable as per policy");

  let decision: DecisionKind;
  if (fraudQuery.length || queryReasons.length) decision = "query";
  else if (payable === 0) decision = "reject";
  else if (payable === billed) decision = "approve";
  else if (roomDelta > 0 || propDelta > 0 || subLimitDelta > 0 || copayDelta > 0 || sumInsuredDelta > 0) decision = "partial";
  else decision = npTotal / billed <= ruleset.decision.approveMaxNonPayableRatio ? "approve" : "partial";

  const citations: Citation[] = [...usedClauses]
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .filter((id) => ruleset.clauses[id])
    .map((id) => ({ clause: id, plan: ruleset.plan, text: ruleset.clauses[id].text }));

  return {
    decision,
    payablePaise: payable,
    billedPaise: billed,
    lines,
    steps,
    citations,
    reasons: [...fraudReasons, ...queryReasons.map((q) => q.message), ...reasons],
    notices,
    queryReasons: [...fraudReasons.map((message) => ({ category: "internal_review" as const, message })), ...queryReasons],
    engineVersion: ENGINE_VERSION,
    rulesetVersion: ruleset.version,
  };
}

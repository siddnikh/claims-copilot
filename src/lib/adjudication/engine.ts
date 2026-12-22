import type { AdjudicationResult, Citation, ClaimFacts, DecisionKind, FactLine, FraudSignalResult, LineDecision } from "@/lib/types";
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

export const ENGINE_VERSION = "1.0.0";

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

export type EngineResult = Omit<AdjudicationResult, "lines"> & { lines: EngineLineDecision[] };

type Ctx = {
  ruleset: Ruleset;
  claimType: ClaimTypeDef | null;
  admission: CalendarDate | null;
  ageAtAdmission: number | null;
  stayDays: number | null;
  billedPaise: number;
  conditions: Set<string>;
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
      return ctx.facts.member?.sumInsuredPaise ?? null;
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

function conditionText(facts: ClaimFacts): string {
  const parts = [facts.diagnosis.value, facts.procedure.value];
  for (const p of facts.pages) {
    parts.push(p.extraction.diagnosis, p.extraction.procedure);
    // Accident history is printed on the discharge summary; other pages' notes are model commentary.
    if (p.docType === "discharge") parts.push(p.extraction.notes);
  }
  return parts.filter(Boolean).join(" \n ");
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
  const text = conditionText(facts);
  const conditions = new Set(ruleset.conditions.filter((c) => matchesAny(text, c.patterns)).map((c) => c.id));
  return {
    ruleset,
    facts,
    claimType: resolveClaimType(ruleset, facts.claimType),
    admission,
    ageAtAdmission: ageAtAdmission(facts, admission),
    stayDays: admission && discharge ? nightsBetween(admission, discharge) : null,
    billedPaise: billed,
    conditions,
    conditionText: text,
    forcedClauses,
  };
}

// ---------- Helpers ----------

function limitPaise(limit: RoomLimit, sumInsuredPaise: number): number {
  return limit.kind === "fixed" ? limit.amountPaise : Math.round((sumInsuredPaise * limit.percent) / 100);
}

const pct = (percent: number) => BigInt(Math.round(percent * 100));

function emptyResult(facts: ClaimFacts, ruleset: Ruleset | null, decision: DecisionKind, reasons: string[]): EngineResult {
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
    reasons,
    engineVersion: ENGINE_VERSION,
    rulesetVersion: ruleset?.version ?? "none",
  };
}

// Result for a claim the engine cannot price (no member record, no ruleset for the plan): sent to query.
export function unadjudicable(facts: ClaimFacts, reason: string, ruleset: Ruleset | null = null): EngineResult {
  return emptyResult(facts, ruleset, "query", [reason]);
}

// ---------- Engine ----------

type Barred = { clause: string; label: string };

export function adjudicateFacts(facts: ClaimFacts, fraud: FraudSignalResult[], ruleset: Ruleset, options: EngineOptions = {}): EngineResult {
  if (!facts.member) return unadjudicable(facts, "Member record not available from the core system", ruleset);

  const queryReasons: string[] = [];
  const usedClauses = new Set<string>();

  // Verified diagnosis interpretation can only add clauses that already exist in this ruleset.
  const forced = new Set<string>();
  if (options.diagnosisInterpretation) {
    const check = verifyInterpretation(options.diagnosisInterpretation, ruleset.clauses);
    if (check.ok) forced.add(check.clause.id);
    else queryReasons.push(check.reason);
  }

  // 1. Billed = sum of lines, duplicated bill pages counted once.
  const deduped = dedupeBillPages(facts);
  const duplicateOf = new Map<number, { original: number; pageId: string }>();
  for (const d of deduped.duplicates) for (const [dup, orig] of d.linePositions) duplicateOf.set(dup, { original: orig, pageId: d.duplicateOfPageId });
  const billed = sumPaise(deduped.lines);

  const ctx = buildContext(facts, ruleset, billed, forced);
  if (!ctx.claimType) return unadjudicable(facts, `Claim type "${facts.claimType}" is not configured for ${ruleset.planName}`, ruleset);
  if (billed <= 0) return unadjudicable(facts, "No bill line items found", ruleset);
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
        queryReasons.push(`Line ${line.position} "${line.description}": ${check.reason}`);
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
      } else if (interp.verdict === "payable") {
        remaining.push({ ...line, category: line.category === "non_payable" ? "other" : line.category });
        continue;
      }
    }
    if (line.category === "non_payable") {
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
  const sumInsured = facts.member.sumInsuredPaise;
  const isRoom = (l: FactLine) => l.category === "room_rent" || l.category === "icu" || matchesAny(l.description, rr.roomPatterns) !== null;
  const roomLines = ctx.claimType.roomRent ? remaining.filter(isRoom) : [];
  const singleRoomLine = roomLines.length === 1;
  const roomTypeIsIcu = matchesAny(facts.roomType.value ?? "", rr.icuPatterns) !== null;
  type RoomCalc = { line: FactLine; payable: number; capped: boolean; rate: number | null; limit: number; days: number | null; icu: boolean };
  const roomCalcs: RoomCalc[] = roomLines.map((line) => {
    const icu = line.category === "icu" || matchesAny(line.description, rr.icuPatterns) !== null || (singleRoomLine && roomTypeIsIcu);
    const limit = limitPaise(icu ? rr.icu : rr.normal, sumInsured);
    const qty = line.quantity && line.quantity > 0 ? line.quantity : null;
    const rate =
      line.ratePaise ?? (qty ? Math.round(line.amountPaise / qty) : null) ?? (singleRoomLine ? facts.roomRatePerDayPaise.value : null) ?? null;
    const days = qty ?? (rate ? line.amountPaise / rate : null) ?? (ctx.stayDays && ctx.stayDays > 0 ? ctx.stayDays : null);
    const capped = rate !== null && days !== null && rate > limit;
    const payable = capped ? Math.min(line.amountPaise, Math.round(limit * (days as number))) : line.amountPaise;
    return { line, payable, capped, rate, limit, days, icu };
  });
  const anyCapped = roomCalcs.some((r) => r.capped);
  let propNum = BigInt(1);
  let propDen = BigInt(1);
  if (anyCapped) {
    if (singleRoomLine && roomCalcs[0].rate) {
      // Per-day rate ratio limit/charged (gold CLM003, 005, 008, 010, 015, 016, 019).
      propNum = BigInt(roomCalcs[0].limit);
      propDen = BigInt(roomCalcs[0].rate);
    } else {
      propNum = BigInt(roomCalcs.reduce((s, r) => s + r.payable, 0));
      propDen = BigInt(roomCalcs.reduce((s, r) => s + r.line.amountPaise, 0));
    }
  }
  const ratioText = `${rupeesText(Number(propNum))}/${rupeesText(Number(propDen))}`;

  for (const calc of roomCalcs) {
    const { line } = calc;
    const kind = calc.icu ? "ICU" : "normal room";
    let reason: string;
    let clauses = [coverage];
    if (calc.capped) {
      reason = `Room rent capped at ₹${rupeesText(calc.limit)}/day (${kind} limit) × ${calc.days} day(s); charged ₹${rupeesText(calc.rate as number)}/day (clause ${rr.limitClause})`;
      clauses = [rr.limitClause];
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
    if (anyCapped && rr.proportionateCategories.includes(line.category)) {
      put({
        ...base,
        payablePaise: scaleToRupeePaise(line.amountPaise, propNum, propDen),
        reason: `Paid at ${ratioText} of charged amount because room rent is above the limit, rounded to the rupee (clause ${rr.proportionateClause})`,
        clauses: [rr.proportionateClause],
      });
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
      queryReasons.push("Admission date not found; waiting periods and age at admission cannot be checked");
    } else {
      const start = parseDate(facts.member.firstPolicyStartDate);
      for (const wp of ruleset.waitingPeriods) {
        const applies = evaluatePredicate(wp.appliesWhen, ctx) || (forced.has(wp.clause) && options.diagnosisInterpretation?.verdict === "waiting_period");
        if (!applies || (wp.exemptWhen && evaluatePredicate(wp.exemptWhen, ctx))) continue;
        if (!start) {
          queryReasons.push(`First policy start date not available; ${wp.label.toLowerCase()} (clause ${wp.clause}) cannot be checked`);
          continue;
        }
        const coveredFrom = "days" in wp.period ? addDays(start, wp.period.days) : addMonths(start, wp.period.months);
        if (compareDates(ctx.admission, coveredFrom) < 0) {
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
    const units = sl.per === "eye" && matchesAny(ctx.conditionText, ruleset.bilateralPatterns) ? 2 : 1;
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
  const payable = Math.max(0, running);

  // 7. Decision.
  const fraudQuery = fraud.filter((f) => f.severity === "high");
  const fraudReasons = [...new Set(fraudQuery.map((f) => f.message))];
  if (fraudQuery.length) usedClauses.add(ruleset.decision.fraudClause);
  if (!barred && subLimitDelta === 0 && copayDelta === 0) reasons.push("Payable as per policy");

  let decision: DecisionKind;
  if (fraudQuery.length || queryReasons.length) decision = "query";
  else if (payable === 0) decision = "reject";
  else if (payable === billed) decision = "approve";
  else if (roomDelta > 0 || propDelta > 0 || subLimitDelta > 0 || copayDelta > 0) decision = "partial";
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
    reasons: [...fraudReasons, ...queryReasons, ...reasons],
    engineVersion: ENGINE_VERSION,
    rulesetVersion: ruleset.version,
  };
}

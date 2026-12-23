import { formatInr } from "@/lib/money";
import { namesCompatible } from "@/lib/fraud/checks";
import { ageInCalendarYears, ageInCompletedYears, normalizeText, parseDate } from "@/lib/claim-utils";

// Pure helpers behind the claim view: the payable waterfall and its sum guard, the fraud-evidence walker,
// the plain-language proposal sentence (UX spec 4.4), the "check before approving" list and the identity grid.
// Everything here is deterministic and shared by the server loader and its tests.

export type AdjStep = { label: string; deltaPaise: number; runningPaise: number; clauses: string[] };
export type AdjLine = {
  position: number;
  description: string;
  category?: string;
  billedPaise: number;
  payablePaise: number;
  reason: string;
  clauses: string[];
  decidedBy?: string;
};
export type AdjInput = {
  decision: "approve" | "partial" | "reject" | "query";
  billedPaise: number;
  payablePaise: number;
  steps: AdjStep[];
  lines: AdjLine[];
};

// ---------- Payable waterfall ----------

export type WaterfallRow =
  | { kind: "billed"; label: string; amountPaise: number; linePositions: number[] }
  | { kind: "duplicates"; label: string; linePositions: number[] }
  | {
      kind: "deduction";
      label: string;
      deltaPaise: number;
      runningPaise: number;
      clauses: string[];
      // Lines this row is made of; empty for claim-level steps (sub-limit, co-pay), which open the step itself.
      linePositions: number[];
      stepIndex: number;
    }
  | { kind: "payable"; label: string; amountPaise: number };

export type Waterfall =
  | { status: "ok"; rows: WaterfallRow[] }
  | { status: "not_computed"; rows: WaterfallRow[]; problem: string }
  | { status: "broken"; rows: WaterfallRow[]; problem: string };

const isDuplicateLine = (l: AdjLine) => l.billedPaise === 0 && /^Duplicate of line/i.test(l.reason);
const notAdjudicated = (l: AdjLine) => /^Not adjudicated/i.test(l.reason);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// A step summarises line deductions when the lines it names add up to exactly its amount. Otherwise it is a
// claim-level step (sub-limit, co-pay, waiting period) and has no lines of its own.
function linesForStep(step: AdjStep, lines: AdjLine[]): number[] {
  if (!step.clauses.length || step.deltaPaise >= 0) return [];
  const cut = lines.filter((l) => l.payablePaise < l.billedPaise && step.clauses.every((c) => l.clauses.includes(c)));
  const sum = cut.reduce((s, l) => s + (l.billedPaise - l.payablePaise), 0);
  return sum === -step.deltaPaise ? cut.map((l) => l.position) : [];
}

export function stepLabel(label: string): string {
  return label
    .replace(/\s*\(clause [\d.]+\)/gi, "")
    .replace(/INR ([\d,]+)/g, "₹$1")
    .trim();
}

// Always sums exactly, in integer paise: billed + every delta = payable. When it does not, the waterfall says so
// instead of hiding the gap (UX spec 3.3.4).
export function buildWaterfall(adj: AdjInput): Waterfall {
  const lines = adj.lines;
  const rows: WaterfallRow[] = [];
  const billedLines = lines.filter((l) => l.billedPaise > 0);
  rows.push({
    kind: "billed",
    label: `Billed (sum of ${plural(billedLines.length, "line")})`,
    amountPaise: adj.billedPaise,
    linePositions: billedLines.map((l) => l.position),
  });
  const dups = lines.filter(isDuplicateLine);
  if (dups.length) rows.push({ kind: "duplicates", label: `Repeated bill page: ${plural(dups.length, "line")} counted once`, linePositions: dups.map((l) => l.position) });
  adj.steps.forEach((s, stepIndex) => {
    rows.push({ kind: "deduction", label: stepLabel(s.label), deltaPaise: s.deltaPaise, runningPaise: s.runningPaise, clauses: s.clauses, linePositions: linesForStep(s, lines), stepIndex });
  });
  rows.push({ kind: "payable", label: "Payable", amountPaise: adj.payablePaise });

  if (adj.steps.length === 0 && lines.length > 0 && lines.every(notAdjudicated)) {
    return { status: "not_computed", rows: rows.filter((r) => r.kind === "billed"), problem: "No amount was computed for this claim. The reasons are in the proposal above." };
  }
  const problem = waterfallProblem(adj);
  return problem ? { status: "broken", rows, problem } : { status: "ok", rows };
}

export function waterfallProblem(adj: AdjInput): string | null {
  const lineBilled = adj.lines.reduce((s, l) => s + l.billedPaise, 0);
  if (lineBilled !== adj.billedPaise) return `Lines add up to ${formatInr(lineBilled)}, but billed is ${formatInr(adj.billedPaise)}.`;
  let running = adj.billedPaise;
  for (const s of adj.steps) {
    running += s.deltaPaise;
    if (running !== s.runningPaise) return `After "${stepLabel(s.label)}" the running total should be ${formatInr(running)}, not ${formatInr(s.runningPaise)}.`;
  }
  if (Math.max(0, running) !== adj.payablePaise) return `Billed less deductions is ${formatInr(running)}, but payable is ${formatInr(adj.payablePaise)}.`;
  // Line-level steps must match the lines themselves, so each line's payable is what the waterfall implies.
  const lineSteps = adj.steps.filter((s) => linesForStep(s, adj.lines).length > 0);
  const linePayable = adj.lines.reduce((s, l) => s + l.payablePaise, 0);
  const claimLevel = adj.steps.filter((s) => !lineSteps.includes(s)).reduce((s, st) => s + st.deltaPaise, 0);
  const barred = adj.steps.some((s) => s.runningPaise === 0 && /^Not payable/i.test(s.label));
  if (!barred && Math.max(0, linePayable + claimLevel) !== adj.payablePaise) {
    return `Line payables (${formatInr(linePayable)}) and claim-level steps (${formatInr(claimLevel)}) do not add up to ${formatInr(adj.payablePaise)}.`;
  }
  return null;
}

// ---------- Fraud and consistency evidence ----------

export type EvidenceRefs = { pageIds: string[]; claims: { id: string | null; externalId: string | null }[]; amounts: { key: string; paise: number }[] };

const PAGE_KEY = /^(pageId|duplicateOfPageId)$/;

// Walks any evidence object: every page id becomes a page chip, every other claim a link, every *Paise key money.
export function collectEvidenceRefs(evidence: unknown): EvidenceRefs {
  const pageIds = new Set<string>();
  const claims: EvidenceRefs["claims"] = [];
  const amounts: EvidenceRefs["amounts"] = [];
  const walk = (v: unknown, key: string | null) => {
    if (Array.isArray(v)) {
      for (const item of v) walk(item, key === "pageIds" ? "pageId" : key);
      return;
    }
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      if ("otherClaimId" in o || "otherExternalId" in o) {
        claims.push({ id: typeof o.otherClaimId === "string" ? o.otherClaimId : null, externalId: typeof o.otherExternalId === "string" ? o.otherExternalId : null });
      }
      for (const [k, child] of Object.entries(o)) walk(child, k);
      return;
    }
    if (key && PAGE_KEY.test(key) && typeof v === "string") pageIds.add(v);
    if (key && /Paise$/.test(key) && typeof v === "number") amounts.push({ key, paise: v });
  };
  walk(evidence, null);
  return { pageIds: [...pageIds], claims, amounts };
}

type PageRow = { pageId: string | null; docType: string | null };
export type EvidenceView =
  | { kind: "total_mismatch"; bill: string | null; printedPaise: number; linesPaise: number; differencePaise: number; pageIds: string[] }
  | { kind: "dates"; check: "discharge_before_admission"; rows: (PageRow & { admission: string; discharge: string })[] }
  | { kind: "dates"; check: "date_in_future"; today: string; rows: (PageRow & { field: string; date: string })[] }
  | { kind: "dates"; check: "bill_before_admission"; admission: string; rows: { pageId: string | null; billDate: string }[] }
  | { kind: "stay_days"; admission: string; discharge: string; stayNights: number; billedRoomDays: number }
  | { kind: "identity"; field: "name" | "age" | "gender"; reference: string | null; rows: (PageRow & { value: string })[] }
  | { kind: "duplicate_page"; pageId: string | null; duplicateOfPageId: string | null; billNumber: string | null }
  | { kind: "altered_copy"; billNumber: string | null; pageIds: string[]; description: string | null; amountsPaise: number[] }
  | { kind: "cross_claim"; otherClaimId: string | null; otherExternalId: string | null; billNumber: string | null; hospital: string | null; totalBilledPaise: number | null }
  | { kind: "pages"; pageIds: string[] }
  | { kind: "page_quotes"; rows: { pageId: string | null; text: string }[] }
  | { kind: "generic"; entries: { key: string; value: string }[]; pageIds: string[] };

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function genericView(evidence: Record<string, unknown>): EvidenceView {
  const entries: { key: string; value: string }[] = [];
  for (const [key, value] of Object.entries(evidence)) {
    if (value == null) continue;
    if (/Paise$/.test(key) && typeof value === "number") entries.push({ key: humanKey(key.replace(/Paise$/, "")), value: formatInr(value) });
    else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") entries.push({ key: humanKey(key), value: String(value) });
    else if (!PAGE_KEY.test(key) && key !== "pageIds" && key !== "pages") entries.push({ key: humanKey(key), value: JSON.stringify(value) });
  }
  return { kind: "generic", entries, pageIds: collectEvidenceRefs(evidence).pageIds };
}

export function humanKey(key: string): string {
  const spaced = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// One purpose-built layout per evidence shape that src/lib/fraud/checks.ts and the engine's trust signals emit.
export function describeEvidence(type: string, evidence: Record<string, unknown>): EvidenceView {
  const check = str(evidence.check);
  if (type === "total_mismatch") {
    const printed = num(evidence.printedTotalPaise);
    const lines = num(evidence.lineSumPaise);
    if (printed != null && lines != null) {
      return { kind: "total_mismatch", bill: str(evidence.bill), printedPaise: printed, linesPaise: lines, differencePaise: num(evidence.differencePaise) ?? printed - lines, pageIds: strs(evidence.pageIds) };
    }
  }
  if (type === "impossible_dates") {
    if (check === "discharge_before_admission") {
      return { kind: "dates", check, rows: arr(evidence.pages).map((p) => ({ pageId: str(p.pageId), docType: str(p.docType), admission: str(p.admission) ?? "", discharge: str(p.discharge) ?? "" })) };
    }
    if (check === "date_in_future") {
      return { kind: "dates", check, today: str(evidence.today) ?? "", rows: arr(evidence.dates).map((d) => ({ pageId: str(d.pageId), docType: str(d.docType), field: str(d.field) ?? "", date: str(d.date) ?? "" })) };
    }
    if (check === "bill_before_admission") {
      return { kind: "dates", check, admission: str(evidence.admission) ?? "", rows: arr(evidence.bills).map((b) => ({ pageId: str(b.pageId), billDate: str(b.billDate) ?? "" })) };
    }
    if (check === "stay_days_mismatch") {
      return { kind: "stay_days", admission: str(evidence.admission) ?? "", discharge: str(evidence.discharge) ?? "", stayNights: num(evidence.stayNights) ?? 0, billedRoomDays: num(evidence.billedRoomDays) ?? 0 };
    }
  }
  if (type === "name_age_mismatch" && (check === "name" || check === "age" || check === "gender")) {
    const listKey = check === "name" ? "names" : check === "age" ? "ages" : "genders";
    const reference = check === "name" ? str(evidence.memberName) : check === "gender" ? str(evidence.memberGender) : strs((evidence.expected as unknown[] | undefined)?.map(String)).join(" or ") || null;
    return {
      kind: "identity",
      field: check,
      reference,
      rows: arr(evidence[listKey]).map((r) => ({ pageId: str(r.pageId), docType: str(r.docType), value: r[check] == null ? "" : String(r[check]) })),
    };
  }
  if (type === "duplicate_bill") {
    if (check === "same_claim_duplicate_page") return { kind: "duplicate_page", pageId: str(evidence.pageId), duplicateOfPageId: str(evidence.duplicateOfPageId), billNumber: str(evidence.billNumber) };
    if (check === "same_claim_altered_copy") {
      return { kind: "altered_copy", billNumber: str(evidence.billNumber), pageIds: strs(evidence.pageIds), description: str(evidence.description), amountsPaise: (Array.isArray(evidence.amountsPaise) ? evidence.amountsPaise : []).filter((n): n is number => typeof n === "number") };
    }
    if (check === "cross_claim_duplicate") {
      return { kind: "cross_claim", otherClaimId: str(evidence.otherClaimId), otherExternalId: str(evidence.otherExternalId), billNumber: str(evidence.billNumber), hospital: str(evidence.hospital), totalBilledPaise: num(evidence.totalBilledPaise) };
    }
  }
  if (type === "page_unreadable") return { kind: "pages", pageIds: strs(evidence.pageIds) };
  if (type === "prompt_injection") return { kind: "page_quotes", rows: arr(evidence.pages).map((p) => ({ pageId: str(p.pageId), text: str(p.quote) ?? "" })) };
  if (type === "low_confidence") return { kind: "page_quotes", rows: arr(evidence.pages).map((p) => ({ pageId: str(p.pageId), text: `Reading confidence ${num(p.confidence)?.toFixed(2) ?? "unknown"}` })) };
  return genericView(evidence);
}

// Signals are red-flag indicators for review, never findings of fraud (legal review F5). The clause they are held
// under is internal and shown separately; the headline says what was seen.
export function signalHeadline(message: string): string {
  return message
    .replace(/\s*\(clause [\d.]+\)\s*$/i, "")
    .replace(/\bfraud\w*\b/gi, "consistency")
    .trim();
}

export function signalClause(message: string): string | null {
  return /\(clause ([\d.]+)\)\s*$/i.exec(message)?.[1] ?? null;
}

export const SIGNAL_SEVERITY_LABEL: Record<string, string> = { high: "Needs review", medium: "Needs review", low: "For information" };

// ---------- Proposal sentence (UX spec 4.4) ----------

export type ProposalInput = AdjInput & {
  reasons: string[];
  plan: string | null;
  signals: { type: string; severity: string; message: string; evidence: Record<string, unknown> }[];
  nonPayableClause?: string;
};

const sentence = (s: string) => {
  const t = s.trim().replace(/\s+/g, " ");
  if (!t) return "";
  return /[.!?]$/.test(t) ? t : `${t}.`;
};
const clauseRef = (text: string) => text.replace(/\(clause ([\d.]+)\)/gi, "($1)").replace(/INR ([\d,]+)/g, "₹$1");

function signalSentence(s: ProposalInput["signals"][number]): string {
  const view = describeEvidence(s.type, s.evidence);
  const clause = signalClause(s.message);
  const ref = clause ? ` (${clause})` : "";
  if (view.kind === "total_mismatch") return `The bill total (${formatInr(view.printedPaise)}) does not match its lines (${formatInr(view.linesPaise)})${ref}.`;
  return sentence(`${signalHeadline(s.message)}${ref}`);
}

// Blocking problem first, then amount changes, then confirmation. Never "AI recommends" or a confidence score.
export function proposalSentence(p: ProposalInput): string {
  const billed = formatInr(p.billedPaise);
  const payable = formatInr(p.payablePaise);
  const high = p.signals.filter((s) => s.severity === "high");
  const deductions = p.steps.filter((s) => s.deltaPaise < 0).map((s) => clauseRef(s.label.replace(/^(.)/, (c) => c.toLowerCase())));

  if (p.decision === "query") {
    const notComputed = p.steps.length === 0 && p.payablePaise === 0 && p.lines.every(notAdjudicated);
    const signalText = [...new Set(high.map(signalSentence))];
    const otherReasons = p.reasons.filter((r) => !high.some((s) => s.message === r) && r !== "Payable as per policy" && !p.steps.some((s) => r === s.label || s.label.includes(r)));
    const parts = ["Needs your review.", ...signalText, ...otherReasons.slice(0, 2).map((r) => sentence(clauseRef(r)))];
    if (notComputed) parts.push("No amount was computed.");
    else parts.push(`The payable shown, ${payable}, is computed from the lines.`);
    return parts.join(" ");
  }
  if (p.decision === "reject") {
    const barred = p.steps.find((s) => s.runningPaise === 0 && /^Not payable/i.test(s.label));
    const why = barred ? clauseRef(barred.label.replace(/^Not payable:\s*/i, "")) : clauseRef(p.reasons[0] ?? "no line is payable");
    return `Nothing payable. ${sentence(why.charAt(0).toUpperCase() + why.slice(1))}`;
  }
  if (p.payablePaise === p.billedPaise) return `Pay in full: ${payable}. Every line is payable${p.plan ? ` under the ${titleCase(p.plan)} plan` : ""}.`;
  if (p.decision === "approve") {
    const removed = formatInr(p.billedPaise - p.payablePaise);
    return `Pay ${payable} of ${billed}. Removed ${removed} of non-payable items (${p.nonPayableClause ?? "5.1"}), under 5% of the bill.`;
  }
  return `Pay ${payable} of ${billed}. Applied in order: ${deductions.join("; ")}.`;
}

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

// ---------- Check before approving ----------

export type CheckPage = {
  pageId: string;
  number: number;
  docType: string | null;
  status: string;
  error: string | null;
  handwritten: boolean | null;
  band: "high" | "check" | "low";
};

export type CheckItem = { id: string; text: string; target: { pageId: string } | { line: number } | { tab: "fraud" | "identity" } };

export function checksBeforeApproving(input: {
  pages: CheckPage[];
  lines: AdjLine[];
  signals: { id: string; severity: string; message: string; type: string }[];
  payablePaise: number;
  kycThresholdPaise?: number;
}): CheckItem[] {
  const items: CheckItem[] = [];
  for (const p of input.pages) {
    if (p.status === "failed") items.push({ id: `page-failed:${p.pageId}`, text: `Page ${p.number} could not be read${p.error ? ` (${firstLine(p.error)})` : ""}. Its lines are not in the bill.`, target: { pageId: p.pageId } });
  }
  for (const p of input.pages) {
    if (p.status !== "done") continue;
    if (p.handwritten) items.push({ id: `page-handwritten:${p.pageId}`, text: `Page ${p.number} (${docLabel(p.docType)}) is handwritten. Check it by eye.`, target: { pageId: p.pageId } });
    else if (p.band !== "high") items.push({ id: `page-confidence:${p.pageId}`, text: `Page ${p.number} (${docLabel(p.docType)}) was read with ${p.band === "low" ? "low" : "less than high"} confidence.`, target: { pageId: p.pageId } });
  }
  for (const l of input.lines) {
    if (l.decidedBy === "extraction_category" && l.payablePaise === 0 && l.billedPaise > 0 && /officer to confirm/i.test(l.reason)) {
      items.push({ id: `line-np:${l.position}`, text: `Line ${l.position} "${l.description}" was marked non-payable by the reading model; it is not on the policy's non-payable list.`, target: { line: l.position } });
    }
  }
  for (const s of input.signals) {
    if (s.severity === "high") items.push({ id: `signal:${s.id}`, text: `Signal needing review: ${signalHeadline(s.message)}.`, target: { tab: "fraud" } });
  }
  const kyc = input.kycThresholdPaise ?? 10_000_000;
  if (input.payablePaise >= kyc && !input.pages.some((p) => p.docType === "id" && p.status === "done")) {
    items.push({ id: "kyc", text: `Payout is ${formatInr(kyc)} or more and no ID document was found: KYC documents are required.`, target: { tab: "identity" } });
  }
  return items;
}

const DOC_LABEL: Record<string, string> = { bill: "Bill", discharge: "Discharge summary", prescription: "Prescription", id: "ID", lab: "Lab report", other: "Other" };
export const docLabel = (t: string | null | undefined) => (t ? (DOC_LABEL[t] ?? t) : "Unclassified");

function firstLine(s: string): string {
  const line = s.split("\n")[0].trim();
  return line.length > 90 ? `${line.slice(0, 89)}…` : line;
}

// ---------- Identity grid ----------

export type IdentityMember = { memberName: string; age: number; gender: string; dateOfBirth: string; policyNumber: string } | null;
export type IdentitySource = { pageId: string; number: number; docType: string | null; name: string | null; age: number | null; gender: string | null; policyNumber: string | null };
export type CellResult = { value: string; match: "match" | "mismatch" | "none" };
export type IdentityRow = { pageId: string; number: number; docType: string | null; name: CellResult; age: CellResult; gender: CellResult; policyNumber: CellResult };

function genderKey(g: string | null | undefined): "M" | "F" | "O" | null {
  const s = normalizeText(g);
  if (!s) return null;
  if (["m", "male", "man", "boy"].includes(s)) return "M";
  if (["f", "female", "woman", "girl"].includes(s)) return "F";
  if (["o", "other", "transgender"].includes(s)) return "O";
  return null;
}

// Same tolerance as the consistency checks: honorifics and initials for names, ±1 year (calendar or completed) for age.
export function identityRows(member: IdentityMember, admissionDate: string | null, sources: IdentitySource[]): IdentityRow[] {
  const expectedAges = new Set<number>();
  if (member?.age != null) expectedAges.add(member.age);
  const dob = parseDate(member?.dateOfBirth);
  const adm = parseDate(admissionDate);
  if (dob && adm) {
    expectedAges.add(ageInCalendarYears(dob, adm));
    expectedAges.add(ageInCompletedYears(dob, adm));
  }
  const cell = (value: string | number | null, ok: (() => boolean) | null): CellResult => {
    if (value == null || value === "") return { value: "", match: "none" };
    if (!ok) return { value: String(value), match: "none" };
    return { value: String(value), match: ok() ? "match" : "mismatch" };
  };
  return sources
    .filter((s) => s.name || s.age != null || s.gender || s.policyNumber)
    .map((s) => ({
      pageId: s.pageId,
      number: s.number,
      docType: s.docType,
      name: cell(s.name, member ? () => namesCompatible(s.name!, member.memberName) : null),
      age: cell(s.age, expectedAges.size ? () => [...expectedAges].some((e) => Math.abs(e - s.age!) <= 1) : null),
      gender: cell(s.gender, member && genderKey(member.gender) ? () => genderKey(s.gender) === genderKey(member.gender) : null),
      policyNumber: cell(s.policyNumber, member ? () => normalizeText(s.policyNumber).replace(/\s/g, "") === normalizeText(member.policyNumber).replace(/\s/g, "") : null),
    }));
}

// ---------- Highlight boxes ----------

export type Box = { x: number; y: number; w: number; h: number };

// bbox is stored as 0-1 fractions, either {x,y,w,h} or [x0,y0,x1,y1]. Anything else, or out of range, is no box:
// the viewer never draws a box it does not have.
export function readBox(raw: unknown): Box | null {
  let box: Box | null = null;
  if (Array.isArray(raw) && raw.length === 4 && raw.every((n) => typeof n === "number")) {
    const [x0, y0, x1, y1] = raw as number[];
    box = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
  } else if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if ([o.x, o.y, o.w, o.h].every((n) => typeof n === "number")) box = { x: o.x as number, y: o.y as number, w: o.w as number, h: o.h as number };
  }
  if (!box || ![box.x, box.y, box.w, box.h].every(Number.isFinite)) return null;
  if (box.w <= 0 || box.h <= 0 || box.x < 0 || box.y < 0 || box.x + box.w > 1.0001 || box.y + box.h > 1.0001) return null;
  return box;
}

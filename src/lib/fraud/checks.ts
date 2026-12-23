import type { ClaimFacts, FraudSignalResult } from "@/lib/types";
import {
  ageInCalendarYears,
  ageInCompletedYears,
  type CalendarDate,
  compareDates,
  dedupeBillPages,
  groupLinesByPage,
  hospitalsMatch,
  nightsBetween,
  normalizeBillNumber,
  normalizeText,
  parseDate,
  rupeesText,
  sumPaise,
  todayDate,
  toIsoDate,
} from "@/lib/claim-utils";

// Severity contract: "high" means a 7.4 document problem and sends the claim to query. "low" is shown to the
// officer but never changes the decision. Gold CLM001-020 has exactly two high cases: CLM008 (total
// mismatch) and CLM016 (impossible dates); CLM007/CLM019 (same bill page twice) are low.

export type CheckOptions = { now?: Date };

const TOTAL_TOLERANCE_PAISE = 100;
const AGE_TOLERANCE_YEARS = 1;

const signal = (type: string, severity: FraudSignalResult["severity"], message: string, evidence: Record<string, unknown>): FraudSignalResult => ({
  type,
  severity,
  message,
  evidence,
});

// ---------- impossible_dates ----------

type DatedDoc = { pageId: string | null; docType: string; admission: CalendarDate | null; discharge: CalendarDate | null; documentDate: CalendarDate | null };

function datedDocs(facts: ClaimFacts): DatedDoc[] {
  const docs: DatedDoc[] = [
    { pageId: facts.admissionDate.pageId, docType: "claim", admission: parseDate(facts.admissionDate.value), discharge: parseDate(facts.dischargeDate.value), documentDate: null },
  ];
  for (const p of facts.pages) {
    const e = p.extraction;
    docs.push({ pageId: p.pageId, docType: p.docType, admission: parseDate(e.admission_date), discharge: parseDate(e.discharge_date), documentDate: parseDate(e.document_date) });
  }
  return docs;
}

export function checkImpossibleDates(facts: ClaimFacts, options: CheckOptions = {}): FraudSignalResult[] {
  const today = todayDate(options.now);
  const docs = datedDocs(facts);
  const out: FraudSignalResult[] = [];

  const reversed = docs.filter((d) => d.admission && d.discharge && compareDates(d.discharge, d.admission) < 0);
  if (reversed.length) {
    out.push(
      signal("impossible_dates", "high", "Discharge date before admission date on documents (clause 7.4)", {
        check: "discharge_before_admission",
        pages: reversed.map((d) => ({ pageId: d.pageId, docType: d.docType, admission: toIsoDate(d.admission!), discharge: toIsoDate(d.discharge!) })),
      }),
    );
  }

  const future = docs.flatMap((d) =>
    (
      [
        ["admission", d.admission],
        ["discharge", d.discharge],
      ] as const
    )
      .filter(([, date]) => date && compareDates(date, today) > 0)
      .map(([field, date]) => ({ pageId: d.pageId, docType: d.docType, field, date: toIsoDate(date!) })),
  );
  if (future.length) {
    out.push(signal("impossible_dates", "high", "Admission or discharge date is in the future (clause 7.4)", { check: "date_in_future", today: toIsoDate(today), dates: future }));
  }

  const admission = parseDate(facts.admissionDate.value);
  const discharge = parseDate(facts.dischargeDate.value);
  if (admission) {
    const early = docs.filter((d) => d.docType === "bill" && d.documentDate && compareDates(d.documentDate, admission) < 0);
    if (early.length) {
      out.push(
        signal("impossible_dates", "high", "Bill dated before the admission date (clause 7.4)", {
          check: "bill_before_admission",
          admission: toIsoDate(admission),
          bills: early.map((d) => ({ pageId: d.pageId, billDate: toIsoDate(d.documentDate!) })),
        }),
      );
    }
  }

  // Room days must equal midnights in the stay (gold: every bill's "x N" equals discharge minus admission).
  if (admission && discharge && compareDates(discharge, admission) >= 0) {
    const nights = nightsBetween(admission, discharge);
    const expected = Math.max(nights, 1);
    const roomLines = facts.lines.filter((l) => (l.category === "room_rent" || l.category === "icu") && l.quantity != null);
    const deduped = new Set(dedupeBillPages(facts).lines.map((l) => l.position));
    const billedDays = roomLines.filter((l) => deduped.has(l.position)).reduce((s, l) => s + (l.quantity ?? 0), 0);
    if (roomLines.length && billedDays !== expected) {
      out.push(
        signal("impossible_dates", "high", "Room-rent days do not match the length of stay (clause 7.4)", {
          check: "stay_days_mismatch",
          admission: toIsoDate(admission),
          discharge: toIsoDate(discharge),
          stayNights: nights,
          billedRoomDays: billedDays,
        }),
      );
    }
  }
  return out;
}

// ---------- total_mismatch ----------

// Per bill (pages sharing a bill number, duplicates removed): printed total vs sum of its lines.
export function checkTotalMismatch(facts: ClaimFacts): FraudSignalResult[] {
  const keptPositions = new Set(dedupeBillPages(facts).lines.map((l) => l.position));
  const bills = new Map<string, { printed: number | null; sum: number; pageIds: string[] }>();
  for (const g of groupLinesByPage(facts)) {
    const lines = g.lines.filter((l) => keptPositions.has(l.position));
    if (!lines.length) continue;
    const key = g.billNumber ?? g.key;
    const b = bills.get(key) ?? { printed: null, sum: 0, pageIds: [] };
    b.sum += sumPaise(lines);
    if (g.printedTotalPaise != null) b.printed = g.printedTotalPaise;
    if (g.pageId) b.pageIds.push(g.pageId);
    bills.set(key, b);
  }
  // Fallback when pages carry no printed total: the claim-level printed total, only for a single bill.
  if (bills.size === 1 && facts.printedTotalPaise.value != null) {
    const only = [...bills.values()][0];
    if (only.printed == null) only.printed = facts.printedTotalPaise.value;
  }
  const out: FraudSignalResult[] = [];
  for (const [bill, b] of bills) {
    if (b.printed == null || Math.abs(b.printed - b.sum) <= TOTAL_TOLERANCE_PAISE) continue;
    out.push(
      signal("total_mismatch", "high", "Bill total does not match its line items (clause 7.4)", {
        bill,
        pageIds: b.pageIds,
        printedTotalPaise: b.printed,
        lineSumPaise: b.sum,
        differencePaise: b.printed - b.sum,
        summary: `printed ₹${rupeesText(b.printed)} vs lines ₹${rupeesText(b.sum)}`,
      }),
    );
  }
  return out;
}

// ---------- name_age_mismatch ----------

const HONORIFICS = new Set(["mr", "mrs", "ms", "miss", "smt", "shri", "sri", "shrimati", "kumari", "kum", "dr", "master", "baby", "late", "md"]);

function nameTokens(name: string): string[] {
  return normalizeText(name)
    .split(" ")
    .filter((t) => t && !HONORIFICS.has(t));
}

// Compatible when every token of the shorter name matches a distinct token of the longer one, exactly or as an
// initial ("G Menon" ~ "Geeta Menon"), and at least one full word matches. Order is ignored ("Menon Geeta").
export function namesCompatible(a: string, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (!ta.length || !tb.length) return true;
  if (ta.join("") === tb.join("")) return true;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const pool = [...long];
  let fullMatch = false;
  for (const t of short) {
    let idx = pool.indexOf(t);
    if (idx >= 0) {
      if (t.length > 1) fullMatch = true;
    } else {
      idx = pool.findIndex((p) => (t.length === 1 && p.startsWith(t)) || (p.length === 1 && t.startsWith(p)));
      if (idx < 0) return false;
    }
    pool.splice(idx, 1);
  }
  return fullMatch;
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// A handwritten page read one letter off ("Chavhan" for "Chauhan", gold CLM009's prescription) is a reading
// variant, not a different person: same token count, every token within one edit, long tokens only.
export function namesReadingVariant(a: string, b: string): boolean {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (!ta.length || ta.length !== tb.length) return false;
  const pool = [...tb];
  let fuzzy = 0;
  for (const t of ta) {
    let idx = pool.indexOf(t);
    if (idx < 0) {
      idx = pool.findIndex((p) => p.length >= 5 && t.length >= 5 && editDistanceAtMostOne(p, t));
      if (idx < 0) return false;
      fuzzy++;
    }
    pool.splice(idx, 1);
  }
  return fuzzy <= 1;
}

function normalizeGender(g: string | null | undefined): "M" | "F" | "O" | null {
  const s = normalizeText(g);
  if (!s) return null;
  if (["m", "male", "man", "boy"].includes(s)) return "M";
  if (["f", "female", "woman", "girl"].includes(s)) return "F";
  if (["o", "other", "transgender"].includes(s)) return "O";
  return null;
}

export function checkNameAgeMismatch(facts: ClaimFacts): FraudSignalResult[] {
  const out: FraudSignalResult[] = [];
  const member = facts.member;
  const people = facts.identities.filter((i) => i.name || i.age != null || i.gender);

  const reference = member?.memberName ?? people.find((p) => p.name)?.name ?? null;
  const handwritten = new Set(facts.pages.filter((p) => p.extraction.handwritten).map((p) => p.pageId));
  const variants = reference
    ? people.filter((p) => p.name && handwritten.has(p.pageId) && !namesCompatible(p.name, reference) && namesReadingVariant(p.name, reference))
    : [];
  if (variants.length) {
    out.push(
      signal("name_spelling_variant", "low", "A handwritten page spells the patient name one letter differently; treated as a reading variant", {
        check: "name",
        memberName: reference,
        names: variants.map((p) => ({ pageId: p.pageId, docType: p.docType, name: p.name })),
      }),
    );
  }
  const variantPages = new Set(variants.map((p) => p.pageId));
  const nameConflicts = reference ? people.filter((p) => p.name && !variantPages.has(p.pageId) && !namesCompatible(p.name, reference)) : [];
  const namedPairs = people.filter((p) => p.name && !variantPages.has(p.pageId));
  const crossConflicts = namedPairs.flatMap((p, i) => namedPairs.slice(i + 1).filter((q) => !namesCompatible(p.name!, q.name!)).map((q) => [p, q]));
  if (nameConflicts.length || crossConflicts.length) {
    out.push(
      signal("name_age_mismatch", "high", "Patient name differs between documents or from the member record (clause 7.4)", {
        check: "name",
        memberName: member?.memberName ?? null,
        names: namedPairs.map((p) => ({ pageId: p.pageId, docType: p.docType, name: p.name })),
      }),
    );
  }

  // Documents print the calendar-year age (gold CLM002: 41 printed, 40 completed), so accept either, ±1.
  const admission = parseDate(facts.admissionDate.value);
  const dob = parseDate(member?.dateOfBirth);
  const expected = new Set<number>();
  if (member?.age != null) expected.add(member.age);
  if (dob && admission) {
    expected.add(ageInCalendarYears(dob, admission));
    expected.add(ageInCompletedYears(dob, admission));
  }
  const aged = people.filter((p) => p.age != null);
  const ageOff = (age: number) => expected.size > 0 && [...expected].every((e) => Math.abs(e - age) > AGE_TOLERANCE_YEARS);
  const ageConflicts = aged.filter((p) => ageOff(p.age!));
  const ages = aged.map((p) => p.age!);
  const spread = ages.length ? Math.max(...ages) - Math.min(...ages) : 0;
  if (ageConflicts.length || spread > AGE_TOLERANCE_YEARS) {
    out.push(
      signal("name_age_mismatch", "high", "Patient age differs between documents or from the date of birth (clause 7.4)", {
        check: "age",
        expected: [...expected],
        ages: aged.map((p) => ({ pageId: p.pageId, docType: p.docType, age: p.age })),
      }),
    );
  }

  const genders = people.map((p) => ({ ...p, g: normalizeGender(p.gender) })).filter((p) => p.g);
  const memberGender = normalizeGender(member?.gender);
  const distinct = new Set([...genders.map((p) => p.g), ...(memberGender ? [memberGender] : [])]);
  if (distinct.size > 1) {
    out.push(
      signal("name_age_mismatch", "high", "Patient gender differs between documents or from the member record (clause 7.4)", {
        check: "gender",
        memberGender,
        genders: genders.map((p) => ({ pageId: p.pageId, docType: p.docType, gender: p.gender })),
      }),
    );
  }
  return out;
}

// ---------- duplicate_bill (within the claim) ----------

export function checkDuplicateWithinClaim(facts: ClaimFacts): FraudSignalResult[] {
  const { duplicates, conflicts } = dedupeBillPages(facts);
  const out: FraudSignalResult[] = duplicates.map((d) =>
    signal("duplicate_bill", "low", `Same bill submitted twice in this claim${d.billNumber ? ` (${d.billNumber})` : ""}; counted once`, {
      check: "same_claim_duplicate_page",
      pageId: d.pageId,
      duplicateOfPageId: d.duplicateOfPageId,
      billNumber: d.billNumber,
    }),
  );
  for (const c of conflicts) {
    out.push(
      signal("duplicate_bill", "high", `Two copies of bill ${c.billNumber} show different amounts (clause 7.4)`, {
        check: "same_claim_altered_copy",
        billNumber: c.billNumber,
        pageIds: c.pageIds,
        description: c.description,
        amountsPaise: c.amountsPaise,
      }),
    );
  }
  return out;
}

// ---------- duplicate_bill (across claims) ----------

export type PriorBill = {
  claimId: string;
  externalId: string | null;
  hospital: string | null;
  billNumber: string | null;
  admissionDate: string | null;
  dischargeDate: string | null;
  totalBilledPaise: number | null;
};

export function billNumbersOf(facts: ClaimFacts): string[] {
  const all = [facts.billNumber.value, ...facts.pages.filter((p) => p.docType === "bill").map((p) => p.extraction.bill_number)];
  return [...new Set(all.map(normalizeBillNumber).filter((b): b is string => !!b))];
}

const sameDate = (a: string | null, b: string | null) => {
  const da = parseDate(a);
  const db = parseDate(b);
  return !!da && !!db && compareDates(da, db) === 0;
};

export function checkCrossClaimDuplicates(facts: ClaimFacts, priors: PriorBill[]): FraudSignalResult[] {
  const ours = new Set(billNumbersOf(facts));
  const billed = sumPaise(dedupeBillPages(facts).lines);
  const out: FraudSignalResult[] = [];
  for (const p of priors) {
    if (p.claimId === facts.claimId) continue;
    const bn = normalizeBillNumber(p.billNumber);
    const sameHospital = hospitalsMatch(p.hospital, facts.hospital.value);
    const hospitalUnknown = !p.hospital || !facts.hospital.value;
    const sameTotal = p.totalBilledPaise != null && p.totalBilledPaise === billed;
    const sameStay = sameDate(p.admissionDate, facts.admissionDate.value) && sameDate(p.dischargeDate, facts.dischargeDate.value);
    let match: string | null = null;
    if (bn && ours.has(bn) && (sameHospital || (hospitalUnknown && sameTotal))) match = "same_hospital_bill_number";
    else if (sameHospital && sameTotal && sameStay) match = "same_hospital_total_dates";
    if (!match) continue;
    out.push(
      signal("duplicate_bill", "high", `Bill already submitted on another claim${p.externalId ? ` (${p.externalId})` : ""} (clause 7.4)`, {
        check: "cross_claim_duplicate",
        match,
        otherClaimId: p.claimId,
        otherExternalId: p.externalId,
        billNumber: p.billNumber,
        hospital: p.hospital,
        totalBilledPaise: p.totalBilledPaise,
      }),
    );
  }
  return out;
}

// All checks that need nothing but the claim's own facts.
export function runClaimChecks(facts: ClaimFacts, options: CheckOptions = {}): FraudSignalResult[] {
  return [...checkTotalMismatch(facts), ...checkImpossibleDates(facts, options), ...checkNameAgeMismatch(facts), ...checkDuplicateWithinClaim(facts)];
}

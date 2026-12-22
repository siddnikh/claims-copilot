import type { ClaimFacts, FactLine } from "@/lib/types";

// ---------- Dates (calendar days, timezone-free) ----------

export type CalendarDate = { y: number; m: number; d: number };

const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})/;
const DMY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

export function parseDate(value: string | null | undefined): CalendarDate | null {
  if (!value) return null;
  const s = value.trim();
  const iso = ISO.exec(s);
  const dmy = iso ? null : DMY.exec(s);
  const parts = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : null;
  if (!parts) return null;
  const [y, m, d] = parts.map(Number);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function dayNumber(date: CalendarDate): number {
  return Math.round(Date.UTC(date.y, date.m - 1, date.d) / 86_400_000);
}

export function toIsoDate(date: CalendarDate): string {
  return `${date.y}-${String(date.m).padStart(2, "0")}-${String(date.d).padStart(2, "0")}`;
}

export function addDays(date: CalendarDate, days: number): CalendarDate {
  const t = new Date(Date.UTC(date.y, date.m - 1, date.d + days));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

// Same day-of-month N months later, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb).
export function addMonths(date: CalendarDate, months: number): CalendarDate {
  const total = date.y * 12 + (date.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return { y, m, d: Math.min(date.d, daysInMonth(y, m)) };
}

export function compareDates(a: CalendarDate, b: CalendarDate): number {
  return dayNumber(a) - dayNumber(b);
}

// Midnights between two dates: the hospital's billed room days.
export function nightsBetween(from: CalendarDate, to: CalendarDate): number {
  return dayNumber(to) - dayNumber(from);
}

// Completed years on `on` (birthday reached counts).
export function ageInCompletedYears(dob: CalendarDate, on: CalendarDate): number {
  const hadBirthday = on.m > dob.m || (on.m === dob.m && on.d >= dob.d);
  return on.y - dob.y - (hadBirthday ? 0 : 1);
}

// The age hospitals and the core system print: current year minus birth year.
export function ageInCalendarYears(dob: CalendarDate, on: CalendarDate): number {
  return on.y - dob.y;
}

export function todayDate(now: Date = new Date()): CalendarDate {
  return { y: now.getUTCFullYear(), m: now.getUTCMonth() + 1, d: now.getUTCDate() };
}

// ---------- Money ----------

// Round num/den half-up to an integer (non-negative inputs; negatives round half away from zero).
export function divRoundHalfUp(num: bigint, den: bigint): bigint {
  if (den <= BigInt(0)) throw new Error("divRoundHalfUp: denominator must be positive");
  const neg = num < BigInt(0);
  const abs = neg ? -num : num;
  const q = (BigInt(2) * abs + den) / (BigInt(2) * den);
  return neg ? -q : q;
}

// paise × num / den, rounded half-up to the whole rupee, returned in paise.
export function scaleToRupeePaise(paise: number, num: bigint, den: bigint): number {
  return Number(divRoundHalfUp(BigInt(paise) * num, den * BigInt(100))) * 100;
}

const inrNumber = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

// "40,000" / "1,00,778" (Indian digit grouping, no symbol) for reason strings.
export function rupeesText(paise: number): string {
  return inrNumber.format(paise / 100);
}

export function sumPaise(lines: { amountPaise: number }[]): number {
  return lines.reduce((s, l) => s + l.amountPaise, 0);
}

// ---------- Text ----------

export function normalizeText(s: string | null | undefined): string {
  return (s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function normalizeBillNumber(s: string | null | undefined): string | null {
  const n = (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return n || null;
}

const HOSPITAL_NOISE = /\b(the|hospital|hospitals|clinic|centre|center|nursing home|multispeciality|multi speciality|multispecialty|pvt|private|ltd|limited)\b/g;

export function normalizeHospital(s: string | null | undefined): string | null {
  const base = normalizeText(s).replace(HOSPITAL_NOISE, " ").replace(/\s+/g, " ").trim();
  return base || null;
}

// Hospital names vary in suffixes and whether the city is printed ("Sunrise Multispeciality Hospital, Pune"
// vs "Sunrise Hospital Pune"): equal after removing noise words, or one name's words all appear in the other.
export function hospitalsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalizeHospital(a);
  const nb = normalizeHospital(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = new Set(na.split(" "));
  const tb = new Set(nb.split(" "));
  const [small, big] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  return [...small].every((t) => big.has(t));
}

export function matchesAny(text: string, patterns: readonly string[]): string | null {
  for (const p of patterns) if (new RegExp(p, "i").test(text)) return p;
  return null;
}

// ---------- Bills: duplicate pages ----------

export type BillGroup = {
  key: string;
  pageId: string | null;
  billNumber: string | null;
  printedTotalPaise: number | null;
  lines: FactLine[];
};

export type DuplicatePage = {
  pageId: string;
  duplicateOfPageId: string;
  billNumber: string | null;
  // duplicate line position -> position of the line that is counted
  linePositions: Map<number, number>;
};

export type DedupedBill = {
  lines: FactLine[];
  duplicates: DuplicatePage[];
  // Same bill number on two pages that share an item with different amounts: an altered copy.
  conflicts: { billNumber: string; pageIds: [string, string]; description: string; amountsPaise: [number, number] }[];
};

function pageExtraction(facts: Pick<ClaimFacts, "pages">, pageId: string | null) {
  return pageId ? facts.pages.find((p) => p.pageId === pageId)?.extraction : undefined;
}

export function groupLinesByPage(facts: Pick<ClaimFacts, "lines" | "pages">): BillGroup[] {
  const groups = new Map<string, BillGroup>();
  for (const line of facts.lines) {
    const key = line.pageId ?? `__line_${line.position}`;
    let g = groups.get(key);
    if (!g) {
      const ex = pageExtraction(facts, line.pageId);
      g = {
        key,
        pageId: line.pageId,
        billNumber: normalizeBillNumber(ex?.bill_number),
        printedTotalPaise: ex?.printed_total != null ? Math.round(ex.printed_total * 100) : null,
        lines: [],
      };
      groups.set(key, g);
    }
    g.lines.push(line);
  }
  return [...groups.values()];
}

const lineKey = (l: FactLine) => `${normalizeText(l.description)}|${l.amountPaise}`;
const fingerprint = (lines: FactLine[]) => lines.map(lineKey).sort().join("\n");

// A page whose bill number (when both pages have one) and full line content equal an earlier page is the
// same bill submitted twice: its lines are dropped so the bill is counted once (gold CLM007, CLM019).
export function dedupeBillPages(facts: Pick<ClaimFacts, "lines" | "pages">): DedupedBill {
  const groups = groupLinesByPage(facts);
  const kept: BillGroup[] = [];
  const duplicates: DuplicatePage[] = [];
  const conflicts: DedupedBill["conflicts"] = [];

  for (const g of groups) {
    const original =
      g.pageId && g.lines.length >= 2
        ? kept.find(
            (k) =>
              k.pageId &&
              fingerprint(k.lines) === fingerprint(g.lines) &&
              (k.billNumber === null || g.billNumber === null || k.billNumber === g.billNumber),
          )
        : undefined;
    if (original && g.pageId && original.pageId) {
      const remaining = [...original.lines];
      const linePositions = new Map<number, number>();
      for (const l of g.lines) {
        const idx = remaining.findIndex((o) => lineKey(o) === lineKey(l));
        linePositions.set(l.position, remaining[idx].position);
        remaining.splice(idx, 1);
      }
      duplicates.push({ pageId: g.pageId, duplicateOfPageId: original.pageId, billNumber: g.billNumber ?? original.billNumber, linePositions });
      continue;
    }
    if (g.billNumber && g.pageId) {
      for (const k of kept) {
        if (k.billNumber !== g.billNumber || !k.pageId) continue;
        for (const l of g.lines) {
          const other = k.lines.find((o) => normalizeText(o.description) === normalizeText(l.description) && o.amountPaise !== l.amountPaise);
          if (other) {
            conflicts.push({ billNumber: g.billNumber, pageIds: [k.pageId, g.pageId], description: l.description, amountsPaise: [other.amountPaise, l.amountPaise] });
            break;
          }
        }
      }
    }
    kept.push(g);
  }

  const dropped = new Set(duplicates.flatMap((d) => [...d.linePositions.keys()]));
  return { lines: facts.lines.filter((l) => !dropped.has(l.position)), duplicates, conflicts };
}

// Billed = sum of line items with duplicated bill pages counted once (never the printed total).
export function billedPaise(facts: Pick<ClaimFacts, "lines" | "pages">): number {
  return sumPaise(dedupeBillPages(facts).lines);
}

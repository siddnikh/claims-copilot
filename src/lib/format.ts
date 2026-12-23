import { formatInr } from "@/lib/money";

export { formatInr };

// Every date in the workbench is shown in India time, whatever the viewer's machine is set to.
export const TIME_ZONE = "Asia/Kolkata";

const DAY_MS = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: TIME_ZONE });
const dayMonthFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: TIME_ZONE });
const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TIME_ZONE });

export type DateInput = Date | string | number;

// A bare "YYYY-MM-DD" is a calendar date (admission, discharge), not an instant: pin it to noon IST so no
// time zone can move it to the previous or next day.
export function toDate(value: DateInput): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string") {
    const m = ISO_DATE.exec(value);
    if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T12:00:00+05:30`);
    // Only ISO timestamps: engines guess at "12/11/2026" (and even "12/11/2026 maybe"), which is exactly the ambiguity to avoid.
    if (!ISO_DATETIME.test(value)) return new Date(Number.NaN);
  }
  return new Date(value);
}

function valid(d: Date) {
  return !Number.isNaN(d.getTime());
}

// "14 Dec 2026". Never the ambiguous 12/11 style.
export function formatDate(value: DateInput | null | undefined): string {
  if (value == null) return "";
  const d = toDate(value);
  return valid(d) ? dateFmt.format(d) : String(value);
}

// "14:02"
export function formatTime(value: DateInput | null | undefined): string {
  if (value == null) return "";
  const d = toDate(value);
  return valid(d) ? timeFmt.format(d) : "";
}

// "14 Dec 2026, 14:02"
export function formatDateTime(value: DateInput | null | undefined): string {
  if (value == null) return "";
  const d = toDate(value);
  return valid(d) ? `${dateFmt.format(d)}, ${timeFmt.format(d)}` : String(value);
}

function istDayNumber(d: Date): number {
  const ist = new Date(d.getTime() + 5.5 * 3_600_000);
  return Math.floor(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) / DAY_MS);
}

// Midnights between admission and discharge, counted on the India calendar.
export function nights(admission: DateInput, discharge: DateInput): number | null {
  const a = toDate(admission);
  const b = toDate(discharge);
  if (!valid(a) || !valid(b)) return null;
  return istDayNumber(b) - istDayNumber(a);
}

// "12 to 16 Dec 2026, 4 nights". Negative stays (tampered dates) are shown as they are, flagged in words.
export function formatStay(admission: DateInput | null | undefined, discharge: DateInput | null | undefined): string {
  if (admission == null || discharge == null) return [formatDate(admission), formatDate(discharge)].filter(Boolean).join(" to ");
  const a = toDate(admission);
  const b = toDate(discharge);
  if (!valid(a) || !valid(b)) return `${String(admission)} to ${String(discharge)}`;
  const n = nights(a, b) as number;
  const sameYear = dateFmt.format(a).slice(-4) === dateFmt.format(b).slice(-4);
  const sameMonth = sameYear && dayMonthFmt.format(a).split(" ")[1] === dayMonthFmt.format(b).split(" ")[1];
  const start = sameMonth ? dayMonthFmt.format(a).split(" ")[0] : sameYear ? dayMonthFmt.format(a) : dateFmt.format(a);
  const length = n < 0 ? `discharge ${-n} ${-n === 1 ? "day" : "days"} before admission` : `${n} ${n === 1 ? "night" : "nights"}`;
  return `${start} to ${dateFmt.format(b)}, ${length}`;
}

// "+₹1,200" / "−₹1,200" / "₹0": for differences such as copilot vs officer payable.
export function formatInrDelta(paise: number): string {
  if (paise === 0) return formatInr(0);
  return paise > 0 ? `+${formatInr(paise)}` : formatInr(paise);
}

// "12 s ago", "4 min ago", "3 h ago", then the date.
export function formatRelative(value: DateInput, now: DateInput = Date.now()): string {
  const diff = Math.max(0, toDate(now).getTime() - toDate(value).getTime());
  if (diff < 60_000) return `${Math.floor(diff / 1000)} s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < DAY_MS) return `${Math.floor(diff / 3_600_000)} h ago`;
  return formatDate(value);
}

// Reads what an officer types in a rupee box: "1,00,000", "₹ 50000", "2500.50". Null when empty or unreadable.
export function parseInrInput(text: string): number | null {
  const cleaned = text.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  if (!cleaned) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

// "820 KB", "4.2 MB": file sizes in upload lists.
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

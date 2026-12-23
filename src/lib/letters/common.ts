import type { ClaimFacts } from "@/lib/types";
import { parseDate, rupeesText } from "@/lib/claim-utils";

export const BIMA_BHAROSA_URL = "https://bimabharosa.irdai.gov.in/";
export const OMBUDSMAN_LIST_URL = "https://www.cioins.co.in";

export type InsurerDetails = {
  name: string;
  irdaiRegistrationNumber: string;
  address: string;
};

export type GrievanceContact = {
  officerName: string;
  email: string;
  phone: string;
  address: string;
};

export type OmbudsmanOffice = { name: string; address: string };

// Everything a letter needs that is not in the adjudication: who sends it, when, and where to complain.
export type LetterContext = {
  insurer: InsurerDetails;
  grievance: GrievanceContact;
  // The member's area office; without it the letter points to the national list.
  ombudsman?: OmbudsmanOffice;
  officerName: string;
  date: string; // ISO yyyy-mm-dd
};

export type ClaimDetails = {
  claimId: string;
  patientName: string | null;
  hospital: string | null;
  admissionDate: string | null;
  dischargeDate: string | null;
};

export type Letter = {
  kind: "settlement" | "rejection" | "query";
  subject: string;
  markdown: string;
};

export function claimDetailsFromFacts(facts: Pick<ClaimFacts, "externalId" | "patientName" | "hospital" | "admissionDate" | "dischargeDate">): ClaimDetails {
  return {
    claimId: facts.externalId,
    patientName: facts.patientName.value,
    hospital: facts.hospital.value,
    admissionDate: facts.admissionDate.value,
    dischargeDate: facts.dischargeDate.value,
  };
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function letterDate(iso: string | null | undefined): string {
  const d = parseDate(iso);
  if (!d) return "not stated";
  return `${d.d} ${MONTHS[d.m - 1]} ${d.y}`;
}

export const inr = (paise: number) => `₹${rupeesText(paise)}`;

// Member letters must never accuse. These patterns cover the banned words plus every message shape the
// document consistency checks (src/lib/fraud/checks.ts) emit, so a signal cannot leak in reworded form.
const BANNED_WORDS = /\b(fraud\w*|tamper\w*|suspicio\w*)/i;
const SIGNAL_PATTERNS = [
  BANNED_WORDS,
  /\baltered\b/i,
  /\bduplicate/i,
  /submitted twice/i,
  /\bdo(es)? not match\b/i,
  /mismatch/i,
  /\bdiffers? (between|from)\b/i,
  /in the future/i,
  /before (the )?admission/i,
  /consistency/i,
  /misrepresent/i,
];

export function containsFraudWording(text: string): boolean {
  return BANNED_WORDS.test(text);
}

export function isConsistencySignalText(text: string, fraudClause: string, knownSignalMessages: readonly string[] = []): boolean {
  if (knownSignalMessages.some((m) => m && text.includes(m))) return true;
  if (new RegExp(`\\bclause ${fraudClause.replace(".", "\\.")}\\b`, "i").test(text)) return true;
  return SIGNAL_PATTERNS.some((p) => p.test(text));
}

export function filterMemberReasons(reasons: readonly string[], fraudClause: string, knownSignalMessages: readonly string[] = []): string[] {
  return reasons.filter((r) => !isConsistencySignalText(r, fraudClause, knownSignalMessages));
}

export function assertMemberSafe(markdown: string): void {
  const hit = BANNED_WORDS.exec(markdown);
  if (hit) throw new Error(`Member letter contains banned wording "${hit[0]}"; it must not be sent`);
}

export const escapeCell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

export function aiAssistanceLine(ctx: LetterContext): string {
  return `Your documents were read with the help of software, and your claim was reviewed and decided by a claims officer of ${ctx.insurer.name.replace(/\.$/, "")}. If you think anything was read or applied wrongly, contact us at ${ctx.grievance.email} or ${ctx.grievance.phone} and a person will review it.`;
}

export function grievanceBlock(ctx: LetterContext): string {
  const g = ctx.grievance;
  const ombudsman = ctx.ombudsman
    ? `${ctx.ombudsman.name}, ${ctx.ombudsman.address} (full list of offices at ${OMBUDSMAN_LIST_URL})`
    : `the office for your area, listed at ${OMBUDSMAN_LIST_URL}`;
  return [
    "**If you disagree**",
    "",
    `1. Write to us: ${g.officerName}, Grievance Officer, ${g.email}, ${g.phone}, ${g.address}. We will reply within 14 days.`,
    `2. You can also register a complaint on Bima Bharosa: ${BIMA_BHAROSA_URL}`,
    `3. If you are not satisfied with our reply, or we do not reply within 30 days, you can approach the Insurance Ombudsman within one year of our reply, free of charge, for claims up to ₹50 lakh: ${ombudsman}.`,
  ].join("\n");
}

export function letterhead(insurer: InsurerDetails, withRegistration: boolean): string {
  const reg = withRegistration ? ` · IRDAI Reg. No. ${insurer.irdaiRegistrationNumber}` : "";
  return `**${insurer.name}**${reg} · ${insurer.address}`;
}

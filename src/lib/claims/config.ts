import type { LetterContext } from "@/lib/letters";

// Pilot settings for the claim view. Values marked "pilot" are placeholders to be replaced by Starr operations.

// Documents a claim type needs before it can be decided (UX spec 3.3.1). Keys are claim types, values doc types.
export const REQUIRED_DOCUMENTS: Record<string, { docType: string; label: string }[]> = {
  inpatient: [
    { docType: "bill", label: "Hospital bill" },
    { docType: "discharge", label: "Discharge summary" },
    { docType: "id", label: "Photo ID" },
    { docType: "prescription", label: "Prescription" },
  ],
};

export const requiredDocuments = (claimType: string) => REQUIRED_DOCUMENTS[claimType] ?? REQUIRED_DOCUMENTS.inpatient;

// Payouts at or above this need KYC documents (₹1 lakh).
export const KYC_THRESHOLD_PAISE = 10_000_000;

// A saved decision waits this long before the push job runs, so Undo only has to cancel a queued job.
export const UNDO_WINDOW_MS = 10_000;

export const OVERRIDE_REASON_CATEGORIES = [
  { id: "extraction_wrong", label: "Extraction wrong" },
  { id: "rule_wrong", label: "Rule wrong" },
  { id: "rule_missing", label: "Rule missing" },
  { id: "policy_interpretation_wrong", label: "Policy interpretation wrong" },
  { id: "signal_wrong", label: "Consistency signal wrong" },
  { id: "other", label: "Other" },
] as const;

export type OverrideReasonCategory = (typeof OVERRIDE_REASON_CATEGORIES)[number]["id"];

export const MIN_NOTE_LENGTH = 10;

// Pilot letterhead and grievance contact (synthetic). Replace with Starr's registered details before any real letter.
export function pilotLetterContext(officerName: string, date: string): LetterContext {
  return {
    insurer: { name: "Starr Health Insurance Ltd.", irdaiRegistrationNumber: "(pilot)", address: "Claims Department (pilot address)" },
    grievance: { officerName: "Grievance Officer (pilot)", email: "grievance@starr.example", phone: "1800-000-0000", address: "Claims Department (pilot address)" },
    officerName,
    date,
  };
}

export const PILOT_LETTER_LINKS = {
  policyWordingUrl: "https://starr.example/policy-wording",
  uploadUrl: "https://starr.example/upload",
  replyEmail: "claims@starr.example",
  contact: "1800-000-0001",
};

export const LAYOUT_COOKIE = "cc-claim-layout";

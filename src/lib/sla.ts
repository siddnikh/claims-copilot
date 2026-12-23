import { toDate, type DateInput } from "@/lib/format";

// IRDAI (policyholder-protection master circular, 5 Sep 2024): reimbursement claims settle within 15 days of submission.
export const SLA_DAYS = 15;
export const SLA_WARNING_DAY = 10;
export const SLA_DANGER_DAY = 13;

const DAY_MS = 86_400_000;

export type SlaTone = "neutral" | "warning" | "destructive";

export type Sla = {
  day: number;
  limit: number;
  overBy: number;
  tone: SlaTone;
  dueAt: Date;
  label: string;
};

// Day 1 is the day the claim was received.
export function slaFor(receivedAt: DateInput, now: DateInput = Date.now(), limit = SLA_DAYS): Sla {
  const received = toDate(receivedAt);
  const day = Math.max(1, Math.floor((toDate(now).getTime() - received.getTime()) / DAY_MS) + 1);
  const overBy = Math.max(0, day - limit);
  const tone: SlaTone = day >= SLA_DANGER_DAY ? "destructive" : day >= SLA_WARNING_DAY ? "warning" : "neutral";
  const label = overBy > 0 ? `Day ${day}, ${overBy} over the ${limit}-day limit` : `Day ${day} of ${limit}`;
  return { day, limit, overBy, tone, dueAt: new Date(received.getTime() + limit * DAY_MS), label };
}

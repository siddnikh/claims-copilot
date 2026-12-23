import { BIMA_BHAROSA_URL, OMBUDSMAN_LIST_URL, aiAssistanceLine, assertMemberSafe, isConsistencySignalText, letterDate, letterhead, type Letter, type LetterContext } from "./common";

export type QueryRecipient = { kind: "hospital" | "tpa" | "member"; name: string };

export type QueryLetterInput = {
  claimId: string;
  policyNumber: string;
  patientName: string;
  submittedOn: string;
  recipient: QueryRecipient;
  // Every missing item, asked for at one go (PPI Regulations 2024, reg 23(4)).
  missingDocuments: string[];
  // A member is asked only after the hospital or TPA, unless the documents are the member's own.
  alreadyRequestedFrom?: { name: string; date: string };
  memberOwnDocuments?: boolean;
  uploadUrl: string;
  replyEmail: string;
  contact: string;
  context: LetterContext;
};

export type QueryLetter = Letter & { kind: "query" };

const INTERNAL_REVIEW = /internal review|officer review|under review|investigat|\bSIU\b|red flag/i;

export function buildQueryLetter(input: QueryLetterInput): QueryLetter {
  const { context: ctx, recipient } = input;
  const docs = [...new Set(input.missingDocuments.map((d) => d.trim()).filter(Boolean))];
  if (!docs.length) throw new Error("A query letter needs at least one missing document");
  const leaky = docs.find((d) => isConsistencySignalText(d, "7.4") || INTERNAL_REVIEW.test(d));
  if (leaky) throw new Error(`Missing-document item mentions an internal review or consistency signal: "${leaky}"`);
  if (recipient.kind === "member" && !input.alreadyRequestedFrom && !input.memberOwnDocuments) {
    throw new Error("Ask the hospital or TPA first: a member query needs alreadyRequestedFrom or memberOwnDocuments");
  }

  const subject = `Documents needed to complete claim ${input.claimId}`;
  const ombudsman = ctx.ombudsman ? `${ctx.ombudsman.name}, ${ctx.ombudsman.address}` : `offices listed at ${OMBUDSMAN_LIST_URL}`;
  const out: string[] = [
    `${letterhead(ctx.insurer, false)} · ${letterDate(ctx.date)}`,
    `To: ${recipient.name} · Claim ${input.claimId} · Policy ${input.policyNumber} · Patient ${input.patientName}`,
    `**Subject: ${subject}**`,
    `Dear ${recipient.name},`,
    `We are processing claim ${input.claimId}, received on ${letterDate(input.submittedOn)}. To complete it, we need the following. This is the complete list; we will not ask for further documents unless something new comes to light in what you send.`,
    docs.map((d, i) => `${i + 1}. ${d}`).join("\n"),
  ];
  if (recipient.kind === "member" && input.alreadyRequestedFrom) {
    out.push(`We have already requested these from ${input.alreadyRequestedFrom.name} on ${letterDate(input.alreadyRequestedFrom.date)}. You only need to send them if you have them to hand.`);
  }
  out.push(
    `Please upload them at ${input.uploadUrl} or email ${input.replyEmail}, quoting claim ${input.claimId}. Your claim will not be closed or rejected only because these documents are late. We will settle it within the regulatory timeline once we have what we need.`,
    `Questions: ${input.contact}. Complaints: write to our Grievance Officer, ${ctx.grievance.officerName}, at ${ctx.grievance.email} or ${ctx.grievance.phone} (we reply within 14 days), register on Bima Bharosa (${BIMA_BHAROSA_URL}), or approach the Insurance Ombudsman free of charge (${ombudsman}).`,
    aiAssistanceLine(ctx),
    `Yours sincerely,  \n${ctx.officerName}, Claims Department, ${ctx.insurer.name}`,
  );

  const markdown = out.join("\n\n") + "\n";
  assertMemberSafe(markdown);
  return { kind: "query", subject, markdown };
}

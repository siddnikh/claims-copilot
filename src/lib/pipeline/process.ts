import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { mergeFacts } from "@/lib/extraction";
import { resolveMember } from "@/lib/pipeline/policy";
import { detectFraud, reportedFraudFlags } from "@/lib/fraud";
import { hookFields } from "@/lib/evals/hook";
import { adjudicate } from "@/lib/adjudication";
import { extractionTrustSignals, unadjudicable } from "@/lib/adjudication/engine";
import type { ClaimFacts, Member } from "@/lib/types";
import type { Claim, Page, Prisma } from "@/generated/prisma/client";

const json = (v: unknown) => v as Prisma.InputJsonValue;

// A page that failed or returned unusable output must not silently drop out of the evidence.
export function buildClaimFacts(claim: Claim, pages: Page[], member: Member | null): ClaimFacts {
  const merged = mergeFacts(claim, pages);
  const readable = new Set(merged.pages.map((p) => p.pageId));
  return { ...merged, member, unreadablePageIds: pages.filter((p) => !readable.has(p.id)).map((p) => p.id) };
}

export async function processClaim(claimId: string) {
  const claim = await db.claim.findUniqueOrThrow({ where: { id: claimId } });
  const pages = await db.page.findMany({ where: { claimId }, omit: { bytes: true }, orderBy: [{ documentId: "asc" }, { pageIndex: "asc" }] });

  const { member, fault } = await resolveMember(claim);

  const facts = buildClaimFacts(claim, pages.map((p) => ({ ...p, bytes: null })), member);
  const fraud = [...(await detectFraud(facts)), ...extractionTrustSignals(facts)];
  const result = fault
    ? unadjudicable(facts, `Core system could not return the policy (${fault.code}): ${fault.faultstring}`)
    : await adjudicate(facts, fraud);
  const fraudFlags = reportedFraudFlags(fraud);

  await db.$transaction([
    db.extractedField.deleteMany({ where: { claimId } }),
    db.lineItem.deleteMany({ where: { claimId } }),
    db.fraudSignal.deleteMany({ where: { claimId } }),
    db.extractedField.createMany({
      data: (["patientName", "admissionDate", "dischargeDate", "diagnosis", "procedure", "hospital", "billNumber", "roomType", "printedTotalPaise"] as const).map(
        (name) => {
          const f = facts[name];
          return {
            claimId,
            name,
            value: f.value === null ? null : String(f.value),
            pageId: f.pageId,
            confidence: f.confidence,
            sourceText: f.quote ?? null,
            bbox: f.bbox ? json(f.bbox) : undefined,
          };
        },
      ),
    }),
    db.lineItem.createMany({
      data: facts.lines.map((line) => {
        const decided = result.lines.find((l) => l.position === line.position);
        return {
          claimId,
          pageId: line.pageId,
          position: line.position,
          description: line.description,
          category: line.category,
          quantity: line.quantity,
          ratePaise: line.ratePaise,
          amountPaise: line.amountPaise,
          bbox: line.bbox ? json(line.bbox) : undefined,
          sourceText: line.quote ?? null,
          payablePaise: decided?.payablePaise,
          reason: decided?.reason,
          clauses: decided?.clauses ?? [],
        };
      }),
    }),
    db.fraudSignal.createMany({
      data: [...fraud, ...result.notices].map((f) => ({ claimId, type: f.type, severity: f.severity, message: f.message, evidence: json(f.evidence) })),
    }),
    db.adjudication.create({
      data: {
        claimId,
        engineVersion: result.engineVersion,
        rulesetVersion: result.rulesetVersion,
        decision: result.decision,
        payablePaise: result.payablePaise,
        billedPaise: result.billedPaise,
        lines: json(result.lines),
        steps: json(result.steps),
        citations: json({ citations: result.citations, reasons: result.reasons }),
      },
    }),
    db.claim.update({
      where: { id: claimId },
      data: {
        member: json(member),
        fields: json(hookFields(facts, result)),
        totalBilledPaise: result.billedPaise,
        decision: result.decision,
        payablePaise: result.payablePaise,
        fraudFlags,
        status: "ready",
        stage: "ready",
        progress: 100,
        readyAt: new Date(),
        error: null,
      },
    }),
  ]);
  await audit(claimId, "system", "claim.adjudicated", json({ decision: result.decision, payablePaise: result.payablePaise, fraudFlags, reasons: result.reasons }));
}

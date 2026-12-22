import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { mergeFacts } from "@/lib/extraction";
import { getPolicy } from "@/lib/core";
import { detectFraud } from "@/lib/fraud";
import { adjudicate } from "@/lib/adjudication";
import { FRAUD_FLAGS, type ClaimFacts, type FraudFlag } from "@/lib/types";
import type { Prisma } from "@/generated/prisma/client";

const json = (v: unknown) => v as Prisma.InputJsonValue;

export async function processClaim(claimId: string) {
  const claim = await db.claim.findUniqueOrThrow({ where: { id: claimId } });
  const pages = await db.page.findMany({ where: { claimId }, orderBy: [{ documentId: "asc" }, { pageIndex: "asc" }] });

  const member = await getPolicy(claim.policyNumber);
  await audit(claimId, "core", "core.policy_fetched", json(member));

  const facts: ClaimFacts = { ...mergeFacts(claim, pages), member };
  const fraud = await detectFraud(facts);
  const result = await adjudicate(facts, fraud);
  // Low-severity signals (a bill page repeated inside one claim) are shown to officers but not reported as fraud flags.
  const fraudFlags = [
    ...new Set(
      fraud
        .filter((f) => f.severity !== "low")
        .map((f) => f.type)
        .filter((t): t is FraudFlag => (FRAUD_FLAGS as readonly string[]).includes(t)),
    ),
  ];

  await db.$transaction([
    db.extractedField.deleteMany({ where: { claimId } }),
    db.lineItem.deleteMany({ where: { claimId } }),
    db.fraudSignal.deleteMany({ where: { claimId } }),
    db.extractedField.createMany({
      data: (["patientName", "admissionDate", "dischargeDate", "diagnosis", "procedure", "hospital", "billNumber", "roomType"] as const).map(
        (name) => ({ claimId, name, value: facts[name].value, pageId: facts[name].pageId, confidence: facts[name].confidence }),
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
          payablePaise: decided?.payablePaise,
          reason: decided?.reason,
          clauses: decided?.clauses ?? [],
        };
      }),
    }),
    db.fraudSignal.createMany({
      data: fraud.map((f) => ({ claimId, type: f.type, severity: f.severity, message: f.message, evidence: json(f.evidence) })),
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
        fields: json({
          patient_name: facts.patientName.value,
          admission_date: facts.admissionDate.value,
          discharge_date: facts.dischargeDate.value,
          diagnosis: facts.diagnosis.value,
          total_billed: result.billedPaise / 100,
        }),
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

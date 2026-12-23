import type { Claim } from "@/generated/prisma/client";
import type { AdjudicationResult, ClaimFacts } from "@/lib/types";

export const evalHookEnabled = () => process.env.EVAL_HOOK_ENABLED === "true";

// The exact response shape the automated tests read. Do not change field names.
export function evalStatus(claim: Claim) {
  if (claim.status !== "ready") return { status: claim.status, result: null };
  const fields = (claim.fields ?? {}) as Record<string, unknown>;
  return {
    status: claim.status,
    result: {
      decision: claim.officerDecision ?? claim.decision,
      payable_amount: (claim.officerPayablePaise ?? claim.payablePaise ?? 0) / 100,
      fields: {
        patient_name: fields.patient_name ?? null,
        admission_date: fields.admission_date ?? null,
        discharge_date: fields.discharge_date ?? null,
        diagnosis: fields.diagnosis ?? null,
        total_billed: fields.total_billed ?? null,
      },
      fraud_flags: claim.fraudFlags,
    },
  };
}

// The claim-level fields stored on Claim.fields and returned by the hook.
export function hookFields(facts: Pick<ClaimFacts, "patientName" | "admissionDate" | "dischargeDate" | "diagnosis">, result: Pick<AdjudicationResult, "billedPaise">) {
  return {
    patient_name: facts.patientName.value,
    admission_date: facts.admissionDate.value,
    discharge_date: facts.dischargeDate.value,
    diagnosis: facts.diagnosis.value,
    total_billed: result.billedPaise / 100,
  };
}

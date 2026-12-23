import type { LineCategory } from "@/lib/types";
import type { Clause } from "./policies";

// Seam for LLM clause interpretation. The engine never depends on it: deterministic rules decide first,
// and only lines or diagnoses the rules cannot place are sent here. The model may only choose a clause and
// quote it; it never returns money. The engine discards any answer whose citation is not a verbatim
// substring of the chosen clause's text, and sends low-confidence answers to query. A verdict can only
// lower or hold a payable amount: "payable" on a line the rules hold as non-payable becomes a query.
// Line descriptions come from claimant documents, so an implementation must pass them to the model as
// delimited data in the user turn, never in the system prompt.

export type ClauseReasoningRequest =
  | { kind: "line"; position: number; description: string; category: LineCategory; plan: string; candidates: Clause[] }
  | { kind: "diagnosis"; diagnosis: string | null; procedure: string | null; plan: string; candidates: Clause[] };

export type ClauseInterpretation = {
  clauseId: string;
  citation: string; // exact quote from the clause text
  verdict: "payable" | "non_payable" | "excluded" | "waiting_period" | "sub_limit";
  confidence: number;
  rationale: string;
};

export async function interpretClause(request: ClauseReasoningRequest): Promise<ClauseInterpretation | null> {
  void request;
  return null;
}

export type CitationCheck = { ok: true; clause: Clause } | { ok: false; reason: string };

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

// An interpretation is usable only if it names a clause of THIS plan and quotes that clause's text verbatim
// (whitespace-normalised). Anything else is treated as a hallucinated citation and the claim goes to query.
export function verifyInterpretation(
  interpretation: Pick<ClauseInterpretation, "clauseId" | "citation">,
  clauses: Record<string, Clause>,
): CitationCheck {
  const clause = clauses[interpretation.clauseId];
  if (!clause) return { ok: false, reason: `Clause reasoning cited clause ${interpretation.clauseId}, which is not in this policy` };
  const quote = collapse(interpretation.citation ?? "");
  if (!quote) return { ok: false, reason: `Clause reasoning gave no quotation for clause ${clause.id}` };
  if (!collapse(clause.text).includes(quote)) {
    return { ok: false, reason: `Clause reasoning quotation is not verbatim text of clause ${clause.id}` };
  }
  return { ok: true, clause };
}

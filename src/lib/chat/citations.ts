// Shared by the server (to decide whether an answer may be shown) and the panel (to render chips).
// Answers cite pages as [p3] and policy clauses as [§4.1]; several in one bracket are allowed: [p3, §4.1].

export const NO_SOURCE = "NO_SOURCE";
export const REFUSAL_TEXT = "No source found in this claim's documents.";

export type CitationToken = { kind: "page"; label: string } | { kind: "clause"; id: string };

export type AnswerSegment = { kind: "text"; text: string } | { kind: "cite"; tokens: CitationToken[] };

const BRACKET = /\[([^\[\]\n]{1,80})\]/g;
const PAGE = /^p(\d{1,3})$/i;
const CLAUSE = /^§\s?(\d{1,2}(?:\.\d{1,2}){0,2})$/;

function readToken(raw: string): CitationToken | null {
  const s = raw.trim();
  const page = PAGE.exec(s);
  if (page) return { kind: "page", label: `p${Number(page[1])}` };
  const clause = CLAUSE.exec(s);
  if (clause) return { kind: "clause", id: clause[1] };
  return null;
}

// A bracket counts as a citation only if every comma-separated part is a page or clause token.
export function segmentAnswer(text: string): AnswerSegment[] {
  const out: AnswerSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(BRACKET)) {
    const tokens = m[1].split(",").map(readToken);
    if (tokens.length === 0 || tokens.some((t) => t === null)) continue;
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    out.push({ kind: "cite", tokens: tokens as CitationToken[] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

export function citationTokens(text: string): CitationToken[] {
  return segmentAnswer(text).flatMap((s) => (s.kind === "cite" ? s.tokens : []));
}

export type Citable = { pages: ReadonlySet<string>; clauses: ReadonlySet<string> };

const isKnown = (t: CitationToken, c: Citable) => (t.kind === "page" ? c.pages.has(t.label) : c.clauses.has(t.id));

export type AnswerCheck =
  | { ok: true; pages: string[]; clauses: string[] }
  | { ok: false; reason: "no_source" | "no_citation" | "unknown_citation" | "empty"; unknown?: string[] };

// An answer is shown only if it cites at least one page or clause of this claim and cites nothing else.
export function checkAnswer(text: string, citable: Citable): AnswerCheck {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  if (trimmed === NO_SOURCE || trimmed.startsWith(NO_SOURCE)) return { ok: false, reason: "no_source" };
  const tokens = citationTokens(trimmed);
  if (tokens.length === 0) return { ok: false, reason: "no_citation" };
  const unknown = tokens.filter((t) => !isKnown(t, citable)).map((t) => (t.kind === "page" ? t.label : `§${t.id}`));
  if (unknown.length) return { ok: false, reason: "unknown_citation", unknown };
  const pages = [...new Set(tokens.flatMap((t) => (t.kind === "page" ? [t.label] : [])))];
  const clauses = [...new Set(tokens.flatMap((t) => (t.kind === "clause" ? [t.id] : [])))];
  return { ok: true, pages, clauses };
}

// Holds streamed text back until it contains a valid citation, so uncited free text never reaches the screen.
// The final check still runs on the whole answer; the panel replaces the draft if that check fails.
export class CitationGate {
  private buffer = "";
  private open = false;

  constructor(private readonly citable: Citable) {}

  push(delta: string): string {
    this.buffer += delta;
    if (this.open) return delta;
    const tokens = citationTokens(this.buffer);
    if (tokens.some((t) => isKnown(t, this.citable)) && !this.buffer.trimStart().startsWith(NO_SOURCE)) {
      this.open = true;
      return this.buffer;
    }
    return "";
  }

  get text() {
    return this.buffer;
  }
}

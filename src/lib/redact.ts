// Helpers for anything that leaves the request: logs, Job.lastError, audit payloads.
// Error text from Prisma, the SOAP core and the model SDK can echo claim data back.

export const MAX_ERROR_CHARS = 200;

export type SafeError = { name: string; code?: string; message: string };

// Aadhaar (12 digits), card and account numbers. Shorter runs are left alone: policy numbers,
// amounts in paise and HTTP statuses must stay readable in an error line.
const LONG_DIGIT_RUN = /\d(?:[\s-]?\d){11,}/g;

export function maskDigitRuns(text: string): string {
  return text.replace(LONG_DIGIT_RUN, (run) => {
    const digits = run.replace(/\D/g, "");
    return `${"X".repeat(digits.length - 4)}${digits.slice(-4)}`;
  });
}

const AADHAAR = /\b\d{4}\s?\d{4}\s?(\d{4})\b/g;

export function maskAadhaar(text: string): string {
  return text.replace(AADHAAR, "XXXX XXXX $1");
}

// Removes markup instead of escaping it: a SOAP body or HTML error page carries member data
// in element text, and nothing downstream needs the structure.
export function stripMarkup(text: string): string {
  const start = text.search(/<\?xml|<!DOCTYPE|<[A-Za-z][\w:-]*[\s>/]/i);
  return start === -1 ? text : `${text.slice(0, start).trimEnd()} [markup removed]`.trim();
}

export function redactText(text: string, max = MAX_ERROR_CHARS): string {
  const clean = maskDigitRuns(stripMarkup(text).replace(/\s+/g, " ").trim());
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

// Prisma validation errors print the whole query, including the values being written.
const OPAQUE_MESSAGE_ERRORS = new Set(["PrismaClientValidationError", "PrismaClientUnknownRequestError", "PrismaClientRustPanicError"]);

export function safeError(err: unknown): SafeError {
  if (!(err instanceof Error)) {
    return { name: "NonError", message: redactText(typeof err === "string" ? err : safeStringify(err)) };
  }
  const raw = err as Error & { code?: unknown };
  const code = typeof raw.code === "string" || typeof raw.code === "number" ? String(raw.code) : undefined;
  const message = OPAQUE_MESSAGE_ERRORS.has(err.name) ? "query rejected (details withheld)" : redactText(err.message);
  return code ? { name: err.name, code, message } : { name: err.name, message };
}

export function safeErrorText(err: unknown): string {
  const e = safeError(err);
  return `${e.name}${e.code ? ` [${e.code}]` : ""}: ${e.message}`;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

// Presigned URLs carry credentials in the query string; origin + path is enough to identify a file.
export function stripQuery(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return redactText(url.split(/[?#]/)[0], 500);
  }
}

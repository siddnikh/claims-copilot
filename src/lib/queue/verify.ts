import { Receiver } from "@upstash/qstash";
import { z } from "zod";

// Only an explicit opt-in skips verification, and never while QStash is actually delivering jobs.
export const qstashVerifyDisabled = () => process.env.QSTASH_VERIFY_DISABLED === "true" && !process.env.QSTASH_TOKEN;

// Without QStash, jobs run in-process and nothing legitimate calls the job routes.
export const jobRoutesEnabled = () => Boolean(process.env.QSTASH_TOKEN) || qstashVerifyDisabled();

let warned = false;

function receiver() {
  const currentSigningKey = process.env.QSTASH_CURRENT_SIGNING_KEY;
  const nextSigningKey = process.env.QSTASH_NEXT_SIGNING_KEY;
  return currentSigningKey && nextSigningKey ? new Receiver({ currentSigningKey, nextSigningKey }) : null;
}

function signedSubject(signature: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(signature.split(".")[1] ?? "", "base64url").toString("utf8")) as { sub?: unknown };
    return typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

// The receiver checks the signature and body; binding the signed subject to this route's path stops a delivery
// for one job route being replayed against the other. The path, not the full URL, is compared so a custom
// domain or a schedule created against another alias still verifies.
export async function verifyQstash(request: Request, body: string, path: string) {
  const r = receiver();
  if (!r) {
    if (!qstashVerifyDisabled()) return false;
    if (!warned) {
      warned = true;
      console.warn("[queue] QSTASH_VERIFY_DISABLED=true: job routes accept unsigned requests");
    }
    return true;
  }
  const signature = request.headers.get("upstash-signature");
  if (!signature) return false;
  const ok = await r.verify({ signature, body, clockTolerance: 5 }).catch(() => false);
  if (!ok) return false;
  const sub = signedSubject(signature);
  if (!sub) return false;
  try {
    return new URL(sub).pathname.replace(/\/+$/, "").endsWith(path);
  } catch {
    return false;
  }
}

export const RunJobBody = z.object({ jobId: z.string().min(1).max(64) });

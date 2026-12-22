import { Receiver } from "@upstash/qstash";

const receiver =
  process.env.QSTASH_CURRENT_SIGNING_KEY && process.env.QSTASH_NEXT_SIGNING_KEY
    ? new Receiver({
        currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY,
        nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY,
      })
    : null;

export async function verifyQstash(request: Request, body: string) {
  if (!receiver) return process.env.NODE_ENV !== "production";
  const signature = request.headers.get("upstash-signature");
  if (!signature) return false;
  return receiver.verify({ signature, body }).catch(() => false);
}

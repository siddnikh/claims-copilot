import { z } from "zod";
import { authorize } from "@/lib/auth/dal";
import { parseQueueParams } from "@/lib/claims/queue-params";
import { loadQueue } from "@/lib/claims/queue";
import { addClaimFile, IntakeError, registerClaim, submitClaim, type StoredFile } from "@/lib/claims/intake";
import { FILE_LIMITS } from "@/lib/files";

const noStore = { "Cache-Control": "no-store" };
const fail = (status: number, error: string, field?: string) => Response.json({ error, ...(field ? { field } : {}) }, { status, headers: noStore });

function intakeFailure(err: unknown) {
  if (err instanceof IntakeError) return fail(err.status, err.message, err.field);
  console.error("[claims] intake failed", err);
  return fail(500, "Couldn't save the claim: something went wrong on the server. Nothing was lost; try again.");
}

export async function GET(request: Request) {
  const auth = await authorize(request, { capability: "claims.view" });
  if (auth.response) return auth.response;
  const params = parseQueueParams(new URL(request.url).searchParams, auth.user.role);
  const queue = await loadQueue(auth.user, params);
  return Response.json({ ...queue, params }, { headers: noStore });
}

const JsonBody = z.discriminatedUnion("intent", [
  z.looseObject({ intent: z.literal("register") }),
  z.object({ intent: z.literal("submit"), claimId: z.string().min(1) }),
]);

// Room for multipart boundaries and the claim id field on top of one file.
const MAX_UPLOAD_BYTES = FILE_LIMITS.maxFileBytes + 64 * 1024;

const formText = (form: FormData, key: string) => {
  const v = form.get(key);
  return typeof v === "string" ? v : undefined;
};

// Three ways in, all for officers and leads:
// - JSON {intent: "register", externalId, policyNumber, claimType, network, intimatedAt}: checks the policy and
//   registers the claim; files follow one per request (Vercel caps a request body at 4.5 MB).
// - multipart {claim, file}: adds a file to a claim this officer registered and has not submitted.
// - JSON {intent: "submit", claimId}: starts reading the pages.
// A multipart request without `claim` does all three at once (externalId, policyNumber, ..., file × n), for scripts.
export async function POST(request: Request) {
  const auth = await authorize(request, { capability: "claims.register" });
  if (auth.response) return auth.response;
  const user = auth.user;
  const type = request.headers.get("content-type") ?? "";

  if (type.startsWith("multipart/form-data")) {
    const length = Number(request.headers.get("content-length") ?? 0);
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return fail(400, "The upload was cut off or malformed. Try the file again.");
    }
    const files = form.getAll("file").filter((f): f is File => f instanceof File);
    if (files.length === 0) return fail(400, "No file was attached.");
    const claimId = formText(form, "claim");

    try {
      if (claimId) {
        if (files.length > 1 && length > MAX_UPLOAD_BYTES) return fail(413, "Send one file per request.");
        const stored: StoredFile[] = [];
        for (const f of files) stored.push(await addClaimFile(claimId, user, { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }));
        return Response.json({ files: stored }, { status: 201, headers: noStore });
      }
      const registered = await registerClaim(
        {
          externalId: formText(form, "externalId"),
          policyNumber: formText(form, "policyNumber"),
          claimType: formText(form, "claimType") || undefined,
          network: formText(form, "network") ? formText(form, "network") !== "false" : undefined,
          intimatedAt: formText(form, "intimatedAt") || null,
        },
        user,
      );
      const stored: StoredFile[] = [];
      const rejected: { filename: string; error: string }[] = [];
      for (const f of files) {
        try {
          stored.push(await addClaimFile(registered.claim.id, user, { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }));
        } catch (err) {
          if (!(err instanceof IntakeError)) throw err;
          rejected.push({ filename: f.name, error: err.message });
        }
      }
      // With every file refused the claim stays registered and empty, so the officer can add files and submit.
      const submitted = stored.length ? await submitClaim(registered.claim.id, user) : null;
      return Response.json({ ...registered, files: stored, rejected, submitted }, { status: 201, headers: noStore });
    } catch (err) {
      return intakeFailure(err);
    }
  }

  const parsed = JsonBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "Send intent register or submit.");
  try {
    if (parsed.data.intent === "register") {
      return Response.json(await registerClaim(parsed.data, user), { status: 201, headers: noStore });
    }
    return Response.json(await submitClaim(parsed.data.claimId, user), { status: 202, headers: noStore });
  } catch (err) {
    return intakeFailure(err);
  }
}

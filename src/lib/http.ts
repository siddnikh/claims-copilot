import { z } from "zod";

const NO_STORE = { "Cache-Control": "no-store" };

export function ok<T>(body: T, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}

export function fail(status: number, error: string, details?: unknown) {
  return Response.json(details === undefined ? { error } : { error, details }, { status, headers: NO_STORE });
}

export async function readJson<T extends z.ZodType>(request: Request, schema: T): Promise<{ data: z.infer<T>; response?: never } | { response: Response; data?: never }> {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { response: fail(400, first ? first.message : "Invalid request.", z.flattenError(parsed.error)) };
  }
  return { data: parsed.data };
}

// Links handed to people (invites) must not follow a spoofed Host header in production.
export function publicBaseUrl(request: Request): string {
  if (process.env.NODE_ENV === "production" && process.env.APP_BASE_URL) return process.env.APP_BASE_URL;
  return new URL(request.url).origin;
}

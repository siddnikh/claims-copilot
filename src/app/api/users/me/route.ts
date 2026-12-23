import { z } from "zod";
import { db } from "@/lib/db";
import { authorize } from "@/lib/auth/dal";
import { ok, readJson } from "@/lib/http";
import { PreferencesPatchSchema, readPreferences } from "@/lib/preferences";

const Body = z.object({ preferences: PreferencesPatchSchema.optional(), tourSeen: z.boolean().optional() }).strict();

export async function PATCH(request: Request) {
  const auth = await authorize(request);
  if (auth.response) return auth.response;
  const body = await readJson(request, Body);
  if (body.response) return body.response;
  const preferences = { ...auth.user.preferences, ...body.data.preferences };
  const updated = await db.user.update({
    where: { id: auth.user.id },
    data: {
      preferences,
      ...(body.data.tourSeen === undefined ? {} : { tourSeenAt: body.data.tourSeen ? new Date() : null }),
    },
  });
  return ok({ preferences: readPreferences(updated.preferences), tourSeenAt: updated.tourSeenAt?.toISOString() ?? null });
}

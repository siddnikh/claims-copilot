import { z } from "zod";

export const PreferencesSchema = z.object({
  theme: z.enum(["system", "light", "dark"]).default("system"),
  density: z.enum(["comfortable", "compact"]).default("comfortable"),
  shortcuts: z.boolean().default(true),
});

export type Preferences = z.infer<typeof PreferencesSchema>;

export const PreferencesPatchSchema = PreferencesSchema.partial().strict();

// Stored JSON may be empty or from an older shape; anything unreadable falls back to defaults.
export function readPreferences(raw: unknown): Preferences {
  const parsed = PreferencesSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : PreferencesSchema.parse({});
}

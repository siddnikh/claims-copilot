import type { ClaimChipTone } from "@/lib/claim-status";

// Status colours are only ever text, icon, outline or a small tint (UX spec 6.2). Pair every tone with an icon or word.
export const TONE_CLASS: Record<ClaimChipTone, string> = {
  neutral: "border-border bg-transparent text-muted-foreground",
  primary: "border-primary/40 bg-transparent text-primary",
  warning: "border-transparent bg-warning-muted text-warning",
  "warning-outline": "border-warning/50 bg-transparent text-warning",
  destructive: "border-transparent bg-destructive-muted text-destructive",
  "destructive-outline": "border-destructive/50 bg-transparent text-destructive",
  success: "border-transparent bg-success-muted text-success",
};

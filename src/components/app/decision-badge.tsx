import { CheckIcon, HelpCircleIcon, MinusIcon, XIcon, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ClaimChipTone } from "@/lib/claim-status";
import { formatInr } from "@/lib/format";
import { cn } from "@/lib/utils";
import { TONE_CLASS } from "@/components/app/tone";

export type DecisionValue = "approve" | "partial" | "reject" | "query";

export const DECISION_LABEL: Record<DecisionValue, string> = {
  approve: "Approve",
  partial: "Partial",
  reject: "Reject",
  query: "Query",
};

// Partial is routine, so it stays neutral rather than a warning (UX spec 6.3).
const TONE: Record<DecisionValue, ClaimChipTone> = {
  approve: "success",
  partial: "neutral",
  reject: "destructive",
  query: "warning",
};

const ICON: Record<DecisionValue, LucideIcon> = { approve: CheckIcon, partial: MinusIcon, reject: XIcon, query: HelpCircleIcon };

export const DECISION_HELP =
  "The copilot's suggestion. Approve means pay in full (small non-payables under 5% of the bill allowed), Partial means pay less than billed, Reject means nothing is payable, Query means the copilot needs you to look.";

export function DecisionBadge({
  decision,
  payablePaise,
  help = false,
  className,
}: {
  decision: DecisionValue;
  payablePaise?: number | null;
  // Wrap in a tooltip with the plain-language meaning of each decision.
  help?: boolean;
  className?: string;
}) {
  const Icon = ICON[decision];
  const badge = (
    <Badge variant="outline" className={cn("tabular-nums", decision === "partial" ? "text-foreground" : TONE_CLASS[TONE[decision]], className)}>
      <Icon aria-hidden />
      {DECISION_LABEL[decision]}
      {payablePaise != null && <span className="font-normal">· {formatInr(payablePaise)}</span>}
    </Badge>
  );
  if (!help) return badge;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-sm">{DECISION_HELP}</TooltipContent>
    </Tooltip>
  );
}

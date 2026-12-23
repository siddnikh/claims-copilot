import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { confidenceBand, confidenceTooltip, type ConfidenceInput } from "@/lib/confidence";
import { cn } from "@/lib/utils";

// Never colour alone and never a raw percentage as the main display (UX spec 3.6). High confidence shows nothing.
export function ConfidenceBand({ showHigh = false, className, ...input }: ConfidenceInput & { showHigh?: boolean; className?: string }) {
  const band = confidenceBand(input);
  if (band === "high" && !showHigh) return null;
  const label = band === "high" ? "High" : band === "check" ? "Check" : "Low";
  const reasons = [
    input.handwritten ? "Handwritten page: check by eye." : null,
    input.language && !/^en/i.test(input.language) ? `Page in ${input.language}: check by eye.` : null,
    input.ruleFlagged ? "A rule-based check failed on this page." : null,
  ].filter(Boolean);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "inline-flex items-center gap-1.5 text-xs font-medium",
              band === "check" && "text-warning",
              band === "low" && "text-destructive",
              band === "high" && "text-muted-foreground",
              className,
            )}
          />
        }
      >
        <span
          aria-hidden
          className={cn(
            "size-2 rounded-full",
            band === "check" && "bg-warning",
            band === "low" && "border-2 border-destructive",
            band === "high" && "bg-muted-foreground/40",
          )}
        />
        {label}
      </TooltipTrigger>
      <TooltipContent className="max-w-xs flex-col items-start">
        <span>{confidenceTooltip(input.confidence)}</span>
        {reasons.map((r) => (
          <span key={r}>{r}</span>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

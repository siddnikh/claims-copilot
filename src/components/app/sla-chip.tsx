import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDate } from "@/lib/format";
import { slaFor } from "@/lib/sla";
import { cn } from "@/lib/utils";
import type { DateInput } from "@/lib/format";

// "Day 6 of 15" with a bar; amber from day 10, red from day 13 (UX spec 3.1).
export function SlaChip({ receivedAt, now, className }: { receivedAt: DateInput; now?: DateInput; className?: string }) {
  const sla = slaFor(receivedAt, now);
  const percent = Math.min(100, Math.round((sla.day / sla.limit) * 100));
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              "inline-flex min-w-24 flex-col gap-1 text-xs tabular-nums",
              sla.tone === "neutral" && "text-muted-foreground",
              sla.tone === "warning" && "font-medium text-warning",
              sla.tone === "destructive" && "font-medium text-destructive",
              className,
            )}
          />
        }
      >
        <span>{sla.label}</span>
        <span aria-hidden className="block h-1 w-full overflow-hidden rounded-full bg-muted">
          <span
            className={cn(
              "block h-full",
              sla.tone === "neutral" && "bg-muted-foreground/50",
              sla.tone === "warning" && "bg-warning",
              sla.tone === "destructive" && "bg-destructive",
            )}
            style={{ width: `${percent}%` }}
          />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        IRDAI requires reimbursement claims to be settled within {sla.limit} days of submission. {sla.label}. Due {formatDate(sla.dueAt)}.
      </TooltipContent>
    </Tooltip>
  );
}

import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  CircleDotIcon,
  FileQuestionIcon,
  GavelIcon,
  Loader2Icon,
  RefreshCwIcon,
  SendIcon,
  XCircleIcon,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { claimChipLabel, claimChipTone, type ClaimChip } from "@/lib/claim-status";
import { cn } from "@/lib/utils";
import { TONE_CLASS } from "@/components/app/tone";

const ICON: Record<ClaimChip["kind"], LucideIcon> = {
  queued: CircleDashedIcon,
  reading: Loader2Icon,
  ready: CircleDotIcon,
  needs_review: AlertTriangleIcon,
  awaiting_documents: FileQuestionIcon,
  pending_signoff: GavelIcon,
  sending_to_core: SendIcon,
  core_retrying: RefreshCwIcon,
  core_confirmed: CheckCircle2Icon,
  core_mismatch: XCircleIcon,
  failed: XCircleIcon,
};

function readingPercent(chip: Extract<ClaimChip, { kind: "reading" }>) {
  if (chip.total) return Math.round(((chip.done ?? 0) / chip.total) * 100);
  return chip.progress ?? 0;
}

// The one status chip every claim shows, everywhere (UX spec 3.0). Derive `chip` with deriveClaimChip().
export function StatusChip({ chip, className }: { chip: ClaimChip; className?: string }) {
  const Icon = ICON[chip.kind];
  const label = claimChipLabel(chip);
  return (
    <span className={cn("inline-flex max-w-full flex-col gap-1", className)}>
      <Badge variant="outline" className={cn("max-w-full", TONE_CLASS[claimChipTone(chip)])} title={label}>
        <Icon aria-hidden className={cn(chip.kind === "reading" && "animate-spin motion-reduce:animate-none")} />
        <span className="truncate">{label}</span>
      </Badge>
      {chip.kind === "reading" && (
        <span
          role="progressbar"
          aria-label="Pages read"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={readingPercent(chip)}
          className="block h-1 w-full overflow-hidden rounded-full bg-muted"
        >
          <span className="block h-full bg-primary transition-[width]" style={{ width: `${readingPercent(chip)}%` }} />
        </span>
      )}
    </span>
  );
}

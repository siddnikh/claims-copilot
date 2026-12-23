import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { COLUMNS } from "@/app/(app)/claims/_components/columns";

export function QueueSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading claims">
      <div className="flex items-end justify-between gap-3">
        <Skeleton className="h-7 w-28" />
        <div className="flex gap-2">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-8 w-36" />
        </div>
      </div>
      <div className="flex gap-2 border-b pb-2">
        {Array.from({ length: 7 }, (_, i) => (
          <Skeleton key={i} className="h-6 w-24" />
        ))}
      </div>
      <div className="flex gap-2">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-7 w-28" />
        ))}
      </div>
      <div className="overflow-hidden rounded-lg border">
        <div className="flex h-10 items-center gap-2 border-b px-2">
          {COLUMNS.map((c) => (
            <div key={c.key} className={cn("shrink-0 text-sm font-medium text-muted-foreground", c.width)}>
              {c.label}
            </div>
          ))}
        </div>
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="flex h-10 items-center gap-2 border-b px-2 last:border-0">
            {COLUMNS.map((c) => (
              <div key={c.key} className={cn("shrink-0", c.width)}>
                <Skeleton className="h-4 w-4/5" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

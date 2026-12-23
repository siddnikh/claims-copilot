import { InfoIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function HowCalculated({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={`How ${title.toLowerCase()} is calculated`}>
        <InfoIcon className="size-3.5" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 text-sm leading-relaxed">
        <p className="font-medium">How this is calculated</p>
        <div className="text-muted-foreground">{children}</div>
      </PopoverContent>
    </Popover>
  );
}

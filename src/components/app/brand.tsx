import Link from "next/link";
import { cn } from "@/lib/utils";

export function Brand({ href = "/", className }: { href?: string; className?: string }) {
  return (
    <Link href={href} className={cn("flex items-center gap-2 text-sm font-semibold tracking-tight", className)}>
      <span aria-hidden className="grid size-5 place-items-center rounded-md bg-primary text-[0.65rem] font-bold text-primary-foreground">
        S
      </span>
      Claims copilot
    </Link>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowRightIcon } from "lucide-react";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { HowCalculated } from "./how";

export function ClaimsLink({ href, count, children, className }: { href: string; count: number; children?: ReactNode; className?: string }) {
  if (count === 0) return <span className={cn("text-xs text-muted-foreground", className)}>{children ?? "No claims"}</span>;
  return (
    <Link href={href} className={cn("inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline", className)}>
      {children ?? `View ${count} ${count === 1 ? "claim" : "claims"}`}
      <ArrowRightIcon className="size-3" aria-hidden />
    </Link>
  );
}

export function MetricTile({
  title,
  value,
  detail,
  how,
  footer,
  tone = "default",
}: {
  title: string;
  value: ReactNode;
  detail?: ReactNode;
  how: ReactNode;
  footer: ReactNode;
  // Colours the detail line only: the headline stays neutral so a good share is never shown in red.
  tone?: "default" | "destructive";
}) {
  return (
    <Card size="sm" className="justify-between">
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
        <HowCalculated title={title}>{how}</HowCalculated>
      </CardHeader>
      <CardContent className="flex flex-col gap-1">
        <span className="text-2xl font-semibold tracking-tight tabular-nums">{value}</span>
        {detail && <span className={cn("text-xs tabular-nums", tone === "destructive" ? "font-medium text-destructive" : "text-muted-foreground")}>{detail}</span>}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-x-3 gap-y-1">{footer}</CardFooter>
    </Card>
  );
}

import Link from "next/link";
import { cn } from "@/lib/utils";

// /legal/terms and /legal/privacy are added separately.
export function SiteFooter({ className }: { className?: string }) {
  return (
    <footer className={cn("border-t px-4 py-3 text-xs text-muted-foreground", className)}>
      <div className="mx-auto flex w-full max-w-screen-2xl flex-wrap items-center justify-between gap-2">
        <p>Starr Health claims copilot. Pilot build on synthetic claims.</p>
        <nav aria-label="Legal" className="flex gap-4">
          <Link href="/legal/terms" className="hover:text-foreground hover:underline">
            Terms
          </Link>
          <Link href="/legal/privacy" className="hover:text-foreground hover:underline">
            Privacy
          </Link>
        </nav>
      </div>
    </footer>
  );
}

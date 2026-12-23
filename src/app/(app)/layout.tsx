import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/app/app-shell";
import { Brand } from "@/components/app/brand";
import { Skeleton } from "@/components/ui/skeleton";
import { getAuth, signInPath } from "@/lib/auth/dal";

// Session reads are request-time data, so the shell streams in behind Suspense (cacheComponents is on).
// Each page and route handler still checks the session and role itself: layouts don't re-run on navigation.
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<ShellFallback />}>
      <AuthedShell>{children}</AuthedShell>
    </Suspense>
  );
}

async function AuthedShell({ children }: { children: ReactNode }) {
  const auth = await getAuth();
  if (!auth.ok) redirect(signInPath(auth.reason));
  return (
    <AppShell user={auth.user} authAt={auth.session.authAt}>
      {children}
    </AppShell>
  );
}

function ShellFallback() {
  return (
    <div className="flex min-h-svh flex-col" aria-busy="true" aria-label="Loading">
      <div className="border-b">
        <div className="mx-auto flex h-12 w-full max-w-screen-2xl items-center gap-4 px-4">
          <Brand href="/claims" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="ml-auto size-6 rounded-full" />
        </div>
      </div>
      <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-3 px-4 py-6">
        <Skeleton className="h-7 w-40" />
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    </div>
  );
}

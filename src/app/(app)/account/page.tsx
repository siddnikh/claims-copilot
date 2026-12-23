import { Suspense } from "react";
import type { Metadata } from "next";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PageHeader } from "@/components/app/page-header";
import { verifySession } from "@/lib/auth/dal";
import { AccountSettings } from "@/app/(app)/account/account-settings";

export const metadata: Metadata = { title: "Account · Starr Claims Copilot" };

async function AccountContent() {
  const user = await verifySession("/account");
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title="Account" description="Your profile, password and how the workbench looks." />
      <AccountSettings lastSignInAt={user.lastSignInAt} />
    </div>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function AccountPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AccountContent />
    </Suspense>
  );
}

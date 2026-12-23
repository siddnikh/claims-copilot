import { Suspense } from "react";
import { InboxIcon } from "lucide-react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PageHeader } from "@/components/app/page-header";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { requireCapability } from "@/lib/auth/dal";

async function ClaimsContent() {
  await requireCapability("claims.view", "/claims");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Claims" />
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <InboxIcon />
          </EmptyMedia>
          <EmptyTitle>The claims queue is not built yet</EmptyTitle>
          <EmptyDescription>Claims will be listed here with their status, proposed decision, fraud flags and the 15-day clock.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function ClaimsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ClaimsContent />
    </Suspense>
  );
}

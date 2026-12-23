import { Suspense } from "react";
import { ScrollTextIcon } from "lucide-react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PageHeader } from "@/components/app/page-header";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { requireCapability } from "@/lib/auth/dal";

async function AuditContent() {
  await requireCapability("audit.view", "/audit");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Audit log" />
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ScrollTextIcon />
          </EmptyMedia>
          <EmptyTitle>The audit log view is not built yet</EmptyTitle>
          <EmptyDescription>Every automated and human event is already recorded. This page will list and filter them.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function AuditPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AuditContent />
    </Suspense>
  );
}

import { Suspense } from "react";
import { ChartColumnIcon } from "lucide-react";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PageHeader } from "@/components/app/page-header";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { requireCapability } from "@/lib/auth/dal";

async function MetricsContent() {
  await requireCapability("metrics.own", "/metrics");
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Metrics" />
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ChartColumnIcon />
          </EmptyMedia>
          <EmptyTitle>Metrics are not built yet</EmptyTitle>
          <EmptyDescription>Turnaround, the share settled within 15 days, override rate and cost per claim will appear here.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function MetricsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <MetricsContent />
    </Suspense>
  );
}

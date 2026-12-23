import { Suspense } from "react";
import type { Metadata } from "next";
import { requireCapability } from "@/lib/auth/dal";
import { parseQueueParams, queueHref } from "@/lib/claims/queue-params";
import { loadQueue, type QueueResult } from "@/lib/claims/queue";
import { QueueSkeleton } from "@/app/(app)/claims/_components/queue-skeleton";
import { QueueView } from "@/app/(app)/claims/_components/queue-view";

export const metadata: Metadata = { title: "Claims · Starr Claims Copilot" };

async function ClaimsContent({ searchParams }: { searchParams: PageProps<"/claims">["searchParams"] }) {
  const raw = await searchParams;
  const preview = parseQueueParams(raw, "officer");
  const user = await requireCapability("claims.view", queueHref(preview, "officer"));
  const params = parseQueueParams(raw, user.role);

  let data: QueueResult | null = null;
  let error: string | null = null;
  try {
    data = await loadQueue(user, params);
  } catch (e) {
    console.error("[claims] queue failed to load", e);
    error = "the database did not answer";
  }
  return <QueueView params={params} data={data} error={error} />;
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function ClaimsPage(props: PageProps<"/claims">) {
  return (
    <Suspense fallback={<QueueSkeleton />}>
      <ClaimsContent searchParams={props.searchParams} />
    </Suspense>
  );
}

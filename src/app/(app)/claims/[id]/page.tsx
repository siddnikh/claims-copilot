import Link from "next/link";
import { Suspense } from "react";
import { FileSearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { ClaimView } from "@/components/claim/claim-view";
import { requireCapability } from "@/lib/auth/dal";
import { loadClaimView } from "./load";

type Props = PageProps<"/claims/[id]">;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function ClaimContent({ params, searchParams }: Props) {
  const { id } = await params;
  const user = await requireCapability("claims.view", `/claims/${encodeURIComponent(id)}`);
  const [data, sp] = await Promise.all([loadClaimView(id, user), searchParams]);
  if (!data) {
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileSearchIcon />
          </EmptyMedia>
          <EmptyTitle>Claim {id} not found</EmptyTitle>
          <EmptyDescription>It may have been registered under another id. Search the queue by claim id or policy number.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button render={<Link href={`/claims?q=${encodeURIComponent(id)}`} />} nativeButton={false}>
            Search the queue
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  const line = Number(first(sp.line));
  return (
    <ClaimView
      key={`${data.claim.id}:${data.adjudication?.id ?? "none"}`}
      data={data}
      initial={{ pageId: first(sp.page), tab: first(sp.tab), field: first(sp.field), line: Number.isInteger(line) ? line : undefined }}
    />
  );
}

function ClaimSkeleton() {
  return (
    <div className="flex h-[calc(100svh-8.5rem)] min-h-[600px] flex-col gap-3" aria-busy="true" aria-label="Loading claim">
      <Skeleton className="h-8 w-2/3" />
      <div className="flex min-h-0 flex-1 gap-3">
        <Skeleton className="hidden w-28 xl:block" />
        <Skeleton className="flex-1" />
        <div className="flex w-[44%] flex-col gap-3">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="mt-auto h-14 w-full" />
        </div>
      </div>
    </div>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function ClaimPage(props: Props) {
  return (
    <Suspense fallback={<ClaimSkeleton />}>
      <ClaimContent {...props} />
    </Suspense>
  );
}

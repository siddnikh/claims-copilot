import { Suspense } from "react";
import type { Metadata } from "next";
import { PageHeader } from "@/components/app/page-header";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { requireCapability } from "@/lib/auth/dal";
import { claimTypeOptions } from "@/lib/claims/intake";
import { FILE_LIMITS } from "@/lib/files";
import { RegisterForm } from "@/app/(app)/claims/new/register-form";

export const metadata: Metadata = { title: "Register a claim · Starr Claims Copilot" };

async function RegisterContent() {
  await requireCapability("claims.register", "/claims/new");
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <PageHeader
        title="Register a claim"
        description="Enter the claim and policy, add every file the member sent, and the copilot starts reading the pages."
      />
      <RegisterForm
        claimTypes={claimTypeOptions()}
        limits={{ maxFileBytes: FILE_LIMITS.maxFileBytes, maxFiles: FILE_LIMITS.maxFilesPerClaim, maxPages: FILE_LIMITS.maxPagesPerClaim }}
      />
    </div>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function RegisterClaimPage() {
  return (
    <Suspense fallback={<PageSkeleton rows={6} />}>
      <RegisterContent />
    </Suspense>
  );
}

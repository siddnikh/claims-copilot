import { Suspense } from "react";
import type { Metadata } from "next";
import { PageSkeleton } from "@/components/app/page-skeleton";
import { PageHeader } from "@/components/app/page-header";
import { requireCapability } from "@/lib/auth/dal";
import { listUsers } from "@/lib/users";
import { UsersAdmin } from "@/app/(app)/admin/users/users-admin";

export const metadata: Metadata = { title: "Users · Starr Claims Copilot" };

async function UsersContent() {
  const me = await requireCapability("users.manage", "/admin/users");
  const users = await listUsers();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Users"
        description="Add officers, team leads and admins. Each person gets a one-time invite link that you send them through Starr's own channel."
      />
      <UsersAdmin initialUsers={users} currentUserId={me.id} />
    </div>
  );
}

// Each page reads the session itself, so it needs its own boundary for client navigations (cacheComponents).
export default function UsersPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <UsersContent />
    </Suspense>
  );
}

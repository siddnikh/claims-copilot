import type { Metadata } from "next";
import Link from "next/link";
import { io } from "next/cache";
import { Suspense } from "react";
import { AuthCard } from "@/components/app/auth-card";
import { Skeleton } from "@/components/ui/skeleton";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { findInvite } from "@/lib/users";
import { SetPasswordForm } from "@/app/invite/[token]/set-password-form";

export const metadata: Metadata = { title: "Set your password · Starr Claims Copilot", robots: { index: false } };

export default function InvitePage({ params }: PageProps<"/invite/[token]">) {
  return (
    <Suspense fallback={<InviteFallback />}>
      <Invite params={params} />
    </Suspense>
  );
}

async function Invite({ params }: { params: PageProps<"/invite/[token]">["params"] }) {
  const { token } = await params;
  await io();
  const user = await findInvite(token);
  if (!user) {
    return (
      <AuthCard
        title="This invite link doesn't work"
        description="It has expired (links last 72 hours), was already used, or a newer link replaced it. Ask your admin to send you a new one."
      >
        <Link href="/sign-in" className="text-sm text-primary underline-offset-4 hover:underline">
          Go to sign in
        </Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={`Welcome, ${user.name}`} description={`Set a password to finish setting up your ${ROLE_LABEL[user.role].toLowerCase()} account.`}>
      <SetPasswordForm token={token} email={user.email} />
    </AuthCard>
  );
}

function InviteFallback() {
  return (
    <AuthCard title="Checking your invite link…">
      <Skeleton className="h-40 w-full" />
    </AuthCard>
  );
}

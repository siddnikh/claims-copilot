import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthCard } from "@/components/app/auth-card";
import { SignInForm } from "@/app/sign-in/sign-in-form";

export const metadata: Metadata = { title: "Sign in · Starr Claims Copilot" };

export default function SignInPage() {
  return (
    <AuthCard title="Sign in" description="For Starr Health claims officers, team leads and admins.">
      <Suspense>
        <SignInForm />
      </Suspense>
      <p className="text-sm text-muted-foreground">
        No account yet? Your admin adds you and sends an invite link. Forgot your password? Ask your admin for a new link.
      </p>
    </AuthCard>
  );
}

"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { AlertCircleIcon, InfoIcon } from "lucide-react";
import { signIn } from "@/api/auth";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { safeNextPath } from "@/lib/utils";

const REASONS: Record<string, string> = {
  idle: "You were signed out after 30 minutes without activity, to protect claim data. Anything you were typing is kept in that tab.",
  expired: "Your session ended after 9 hours. Sign in again to continue.",
  ended: "Your session was ended because your account changed. Sign in again.",
};

export function SignInForm() {
  const router = useRouter();
  const params = useSearchParams();
  const reason = REASONS[params.get("reason") ?? ""];
  const next = safeNextPath(params.get("next"));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        setError(null);
        startTransition(async () => {
          try {
            await signIn(String(data.get("email") ?? ""), String(data.get("password") ?? ""));
            router.replace(next);
            router.refresh();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Couldn't sign in. Try again.");
          }
        });
      }}
    >
      {reason && !error && (
        <Alert>
          <InfoIcon />
          <AlertDescription>{reason}</AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="email">Work email</FieldLabel>
          <Input id="email" name="email" type="email" autoComplete="username" required autoFocus />
        </Field>
        <Field>
          <FieldLabel htmlFor="password">Password</FieldLabel>
          <Input id="password" name="password" type="password" autoComplete="current-password" required />
        </Field>
      </FieldGroup>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { AlertCircleIcon } from "lucide-react";
import { acceptInvite } from "@/api/auth";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const MIN = 12;

export function SetPasswordForm({ token, email }: { token: string; email: string }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const tooShort = password.length < MIN;
  const mismatch = confirm.length > 0 && confirm !== password;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (tooShort || confirm !== password) return;
        setError(null);
        startTransition(async () => {
          try {
            await acceptInvite(token, password);
            router.replace("/claims");
            router.refresh();
          } catch (err) {
            setError(err instanceof Error ? err.message : "Couldn't set your password. Try again.");
          }
        });
      }}
    >
      {error && (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="email">Work email</FieldLabel>
          <Input id="email" name="email" value={email} autoComplete="username" readOnly className="bg-muted/50" />
        </Field>
        <Field data-invalid={touched && tooShort ? true : undefined}>
          <FieldLabel htmlFor="password">New password</FieldLabel>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={touched && tooShort ? true : undefined}
            autoFocus
            required
          />
          <FieldDescription>
            At least {MIN} characters. A short sentence is easier to remember than symbols.
            {password.length > 0 && tooShort && ` ${MIN - password.length} more to go.`}
          </FieldDescription>
        </Field>
        <Field data-invalid={mismatch ? true : undefined}>
          <FieldLabel htmlFor="confirm">Type it again</FieldLabel>
          <Input
            id="confirm"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            aria-invalid={mismatch ? true : undefined}
            required
          />
          {mismatch && <FieldError>The two passwords don&apos;t match.</FieldError>}
        </Field>
      </FieldGroup>
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Setting password…" : "Set password and sign in"}
      </Button>
    </form>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { AlertCircleIcon } from "lucide-react";
import { toast } from "sonner";
import { changePassword } from "@/api/auth";
import { updateMe } from "@/api/users";
import { useTheme } from "@/components/app/theme";
import { useCurrentUser, useSetPreferences } from "@/components/app/user-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { formatDateTime, formatInr } from "@/lib/format";
import type { Preferences } from "@/lib/preferences";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-2 py-2 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function AccountSettings({ lastSignInAt }: { lastSignInAt: string | null }) {
  const user = useCurrentUser();
  const setPreferences = useSetPreferences();
  const { setTheme } = useTheme();
  const router = useRouter();

  const save = (change: Partial<Preferences>) => {
    const previous = user.preferences;
    setPreferences({ ...previous, ...change });
    if (change.theme) setTheme(change.theme);
    updateMe({ preferences: change })
      .then(() => {
        toast.success("Saved.");
        router.refresh();
      })
      .catch((e: Error) => {
        setPreferences(previous);
        if (change.theme) setTheme(previous.theme);
        toast.error(`Couldn't save: ${e.message}. Your previous setting is back.`);
      });
  };

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
          <CardDescription>Set by your admin. Ask them if something here is wrong.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <Row label="Name">{user.name}</Row>
            <Row label="Employee id">{user.employeeId ? <span className="font-mono">{user.employeeId}</span> : <span className="text-muted-foreground">Not set</span>}</Row>
            <Row label="Email">{user.email}</Row>
            <Row label="Role">{ROLE_LABEL[user.role]}</Row>
            <Row label="Approval limit">
              {user.role === "admin" ? (
                <span className="text-muted-foreground">Admins don&apos;t decide claims</span>
              ) : user.approvalLimitPaise == null ? (
                <span className="text-muted-foreground">Pilot default</span>
              ) : (
                <span className="tabular-nums">{formatInr(user.approvalLimitPaise)}</span>
              )}
            </Row>
            <Row label="Last sign-in">{lastSignInAt ? formatDateTime(lastSignInAt) : "Now"}</Row>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Display</CardTitle>
          <CardDescription>Saved to your account, so it follows you to any computer.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field>
              <FieldLabel>Theme</FieldLabel>
              <ToggleGroup variant="outline" value={[user.preferences.theme]} onValueChange={(v) => v[0] && save({ theme: v[0] as Preferences["theme"] })}>
                <ToggleGroupItem value="system">System</ToggleGroupItem>
                <ToggleGroupItem value="light">Light</ToggleGroupItem>
                <ToggleGroupItem value="dark">Dark</ToggleGroupItem>
              </ToggleGroup>
            </Field>
            <Field>
              <FieldLabel>Table density</FieldLabel>
              <ToggleGroup variant="outline" value={[user.preferences.density]} onValueChange={(v) => v[0] && save({ density: v[0] as Preferences["density"] })}>
                <ToggleGroupItem value="comfortable">Comfortable</ToggleGroupItem>
                <ToggleGroupItem value="compact">Compact</ToggleGroupItem>
              </ToggleGroup>
            </Field>
            <Field orientation="horizontal">
              <Checkbox id="shortcuts" checked={user.preferences.shortcuts} onCheckedChange={(checked) => save({ shortcuts: checked === true })} />
              <div className="flex flex-col gap-0.5">
                <FieldLabel htmlFor="shortcuts">Keyboard shortcuts</FieldLabel>
                <FieldDescription>Single keys like J, K and N. Press ? anywhere to see the list.</FieldDescription>
              </div>
            </Field>
            <Field orientation="horizontal" className="justify-between">
              <div className="flex flex-col gap-0.5">
                <FieldLabel>Tour</FieldLabel>
                <FieldDescription>Three short tips on the next claim you open.</FieldDescription>
              </div>
              <Button
                variant="outline"
                onClick={() =>
                  updateMe({ tourSeen: false })
                    .then(() => toast.success("The tour will show on the next claim you open."))
                    .catch((e: Error) => toast.error(`Couldn't reset the tour: ${e.message}`))
                }
              >
                Show the tour again
              </Button>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      <PasswordCard />
    </div>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>Changing it signs you out on every other computer.</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            startTransition(async () => {
              try {
                await changePassword(current, next);
                setCurrent("");
                setNext("");
                toast.success("Password changed. Other sessions were signed out.");
              } catch (err) {
                setError((err as Error).message);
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
          <input type="text" name="username" autoComplete="username" className="hidden" readOnly />
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="current-password">Current password</FieldLabel>
              <Input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
            </Field>
            <Field>
              <FieldLabel htmlFor="new-password">New password</FieldLabel>
              <Input id="new-password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} minLength={12} required />
              <FieldDescription>At least 12 characters.</FieldDescription>
            </Field>
          </FieldGroup>
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? "Changing…" : "Change password"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

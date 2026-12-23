"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { MoreHorizontalIcon, PlusIcon, Trash2Icon, UserPlusIcon, UsersIcon } from "lucide-react";
import { toast } from "sonner";
import { addUsers, reissueInvite, updateUser, type NewUser, type UserPatch } from "@/api/users";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROLE_LABEL, type Role } from "@/lib/auth/roles";
import { formatDate, formatInr, formatRelative, parseInrInput } from "@/lib/format";
import type { Invite, UserRow, UserStatus } from "@/lib/users";
import { cn } from "@/lib/utils";
import { InviteLinks } from "@/app/(app)/admin/users/invite-links";
import { RoleSelect } from "@/app/(app)/admin/users/role-select";

const MAX_ROWS = 10;

type DraftRow = { key: number; name: string; email: string; employeeId: string; role: Role; limit: string };

const emptyRow = (key: number): DraftRow => ({ key, name: "", email: "", employeeId: "", role: "officer", limit: "" });

const STATUS: Record<UserStatus, { label: string; className: string }> = {
  invited: { label: "Invited", className: "border-warning/50 text-warning" },
  active: { label: "Active", className: "border-transparent bg-success-muted text-success" },
  deactivated: { label: "Deactivated", className: "text-muted-foreground" },
};

function StatusBadge({ user }: { user: UserRow }) {
  const s = STATUS[user.status];
  const expired = user.status === "invited" && user.inviteExpired;
  return (
    <span className="inline-flex flex-col gap-0.5">
      <Badge variant="outline" className={cn(s.className, expired && "border-destructive/50 text-destructive")}>
        {expired ? "Invite expired" : s.label}
      </Badge>
      {user.status === "invited" && user.inviteExpiresAt && !expired && (
        <span className="text-xs text-muted-foreground">Link valid until {formatDate(user.inviteExpiresAt)}</span>
      )}
    </span>
  );
}

type Pending =
  | { kind: "role"; user: UserRow; role: Role }
  | { kind: "limit"; user: UserRow; limit: string }
  | { kind: "deactivate"; user: UserRow }
  | { kind: "reissue"; user: UserRow };

export function UsersAdmin({ initialUsers, currentUserId }: { initialUsers: UserRow[]; currentUserId: string }) {
  const router = useRouter();
  const [users, setUsers] = useState(initialUsers);
  const [adding, setAdding] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [links, setLinks] = useState<Invite[] | null>(null);
  const [busy, startTransition] = useTransition();

  const replace = (u: UserRow) => setUsers((list) => list.map((x) => (x.id === u.id ? u : x)));

  const patch = (user: UserRow, body: UserPatch, success: string) =>
    startTransition(async () => {
      try {
        const { user: updated } = await updateUser(user.id, body);
        replace(updated);
        setPending(null);
        toast.success(success);
        router.refresh();
      } catch (e) {
        toast.error(`Couldn't save the change: ${(e as Error).message}`);
      }
    });

  const reissue = (user: UserRow) =>
    startTransition(async () => {
      try {
        const { invite } = await reissueInvite(user.id);
        replace(invite.user);
        setPending(null);
        setLinks([invite]);
      } catch (e) {
        toast.error(`Couldn't create a new link: ${(e as Error).message}`);
      }
    });

  const onlyMe = users.length <= 1;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground tabular-nums">
          {users.filter((u) => u.status === "active").length} active · {users.filter((u) => u.status === "invited").length} invited ·{" "}
          {users.filter((u) => u.status === "deactivated").length} deactivated
        </p>
        <Button onClick={() => setAdding(true)}>
          <UserPlusIcon />
          Add people
        </Button>
      </div>

      {onlyMe ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <UsersIcon />
            </EmptyMedia>
            <EmptyTitle>You&apos;re the only person here</EmptyTitle>
            <EmptyDescription>Add the pilot&apos;s officers and team lead. You&apos;ll get one invite link per person to send them.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setAdding(true)}>
              <UserPlusIcon />
              Add people
            </Button>
          </EmptyContent>
        </Empty>
      ) : null}

      <div className="rounded-lg border">
        <Table>
          <TableHeader className="sticky top-12 bg-background">
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Approval limit</TableHead>
              <TableHead>Last active</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((u) => {
              const me = u.id === currentUserId;
              return (
                <TableRow key={u.id} className={cn(u.status === "deactivated" && "text-muted-foreground")}>
                  <TableCell>
                    <div className="flex flex-col">
                      <span className="font-medium">
                        {u.name}
                        {me && <span className="font-normal text-muted-foreground"> (you)</span>}
                      </span>
                      {u.employeeId && <span className="font-mono text-xs text-muted-foreground">{u.employeeId}</span>}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">{u.email}</TableCell>
                  <TableCell>{ROLE_LABEL[u.role]}</TableCell>
                  <TableCell>
                    <StatusBadge user={u} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {u.role === "admin" ? <span className="text-muted-foreground">Doesn&apos;t decide</span> : u.approvalLimitPaise == null ? <span className="text-muted-foreground">Pilot default</span> : formatInr(u.approvalLimitPaise)}
                  </TableCell>
                  <TableCell className="text-sm tabular-nums">{u.lastActiveAt ? formatRelative(u.lastActiveAt) : <span className="text-muted-foreground">Never</span>}</TableCell>
                  <TableCell>
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${u.name}`} />}>
                        <MoreHorizontalIcon />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        <DropdownMenuGroup>
                          <DropdownMenuItem disabled={me || u.status === "deactivated"} onClick={() => setPending({ kind: "reissue", user: u })}>
                            {u.status === "invited" ? "Send a new invite link" : "Reset password (new link)"}
                          </DropdownMenuItem>
                          <DropdownMenuItem disabled={me} onClick={() => setPending({ kind: "role", user: u, role: u.role })}>
                            Change role
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={u.role === "admin"}
                            onClick={() => setPending({ kind: "limit", user: u, limit: u.approvalLimitPaise == null ? "" : String(u.approvalLimitPaise / 100) })}
                          >
                            Change approval limit
                          </DropdownMenuItem>
                        </DropdownMenuGroup>
                        <DropdownMenuSeparator />
                        {u.status === "deactivated" ? (
                          <DropdownMenuItem onClick={() => patch(u, { active: true }, `${u.name} can sign in again.`)}>Reactivate</DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem variant="destructive" disabled={me} onClick={() => setPending({ kind: "deactivate", user: u })}>
                            Deactivate
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        People are never deleted: audit records and decisions refer to them. Deactivating ends their sessions at once. Every change here is written to the audit log.
      </p>

      <AddPeopleDialog
        open={adding}
        onOpenChange={setAdding}
        onAdded={(invites) => {
          setUsers((list) => [...list, ...invites.map((i) => i.user)]);
          router.refresh();
        }}
      />

      <Dialog open={links !== null} onOpenChange={(o) => !o && setLinks(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>New invite link</DialogTitle>
            <DialogDescription>The previous link, password and sessions no longer work.</DialogDescription>
          </DialogHeader>
          {links && <InviteLinks invites={links} />}
        </DialogContent>
      </Dialog>

      <Dialog open={pending?.kind === "role"} onOpenChange={(o) => !o && setPending(null)}>
        <DialogContent>
          {pending?.kind === "role" && (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                patch(pending.user, { role: pending.role }, `${pending.user.name} is now ${ROLE_LABEL[pending.role].toLowerCase()}.`);
              }}
            >
              <DialogHeader>
                <DialogTitle>Change role for {pending.user.name}</DialogTitle>
                <DialogDescription>They will be signed out and need to sign in again for the new role to apply.</DialogDescription>
              </DialogHeader>
              <Field>
                <FieldLabel htmlFor="role">Role</FieldLabel>
                <RoleSelect id="role" value={pending.role} onChange={(role) => setPending({ ...pending, role })} />
                <FieldDescription>Admins manage accounts but can&apos;t decide claims. Team leads sign off rejections.</FieldDescription>
              </Field>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setPending(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy || pending.role === pending.user.role}>
                  {busy ? "Saving…" : "Save role"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={pending?.kind === "limit"} onOpenChange={(o) => !o && setPending(null)}>
        <DialogContent>
          {pending?.kind === "limit" && (
            <form
              className="flex flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                const paise = parseInrInput(pending.limit);
                if (pending.limit.trim() && paise === null) return toast.error("Enter the limit in rupees, for example 1,00,000.");
                patch(pending.user, { approvalLimitPaise: paise }, `Approval limit saved for ${pending.user.name}.`);
              }}
            >
              <DialogHeader>
                <DialogTitle>Approval limit for {pending.user.name}</DialogTitle>
                <DialogDescription>Decisions above this amount wait for a team lead&apos;s approval. Leave empty to use the pilot default.</DialogDescription>
              </DialogHeader>
              <Field>
                <FieldLabel htmlFor="limit">Limit in rupees</FieldLabel>
                <Input id="limit" inputMode="decimal" placeholder="1,00,000" className="tabular-nums" value={pending.limit} onChange={(e) => setPending({ ...pending, limit: e.target.value })} />
                {parseInrInput(pending.limit) !== null && <FieldDescription className="tabular-nums">{formatInr(parseInrInput(pending.limit) as number)}</FieldDescription>}
              </Field>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setPending(null)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy ? "Saving…" : "Save limit"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={pending?.kind === "deactivate" || pending?.kind === "reissue"} onOpenChange={(o) => !o && setPending(null)}>
        <AlertDialogContent>
          {pending?.kind === "deactivate" && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Deactivate {pending.user.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  They are signed out everywhere at once and can&apos;t sign in. Their decisions and audit history stay. You can reactivate them later.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive" disabled={busy} onClick={() => patch(pending.user, { active: false }, `${pending.user.name} was deactivated.`)}>
                  {busy ? "Deactivating…" : "Deactivate"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
          {pending?.kind === "reissue" && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>New link for {pending.user.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  {pending.user.status === "active"
                    ? "Their current password and open sessions stop working now. They set a new password from the link."
                    : "The previous invite link stops working."}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction disabled={busy} onClick={() => reissue(pending.user)}>
                  {busy ? "Creating link…" : "Create new link"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AddPeopleDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; onAdded: (invites: Invite[]) => void }) {
  const [rows, setRows] = useState<DraftRow[]>([emptyRow(0)]);
  const [nextKey, setNextKey] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [busy, startTransition] = useTransition();

  const reset = () => {
    setRows([emptyRow(0)]);
    setNextKey(1);
    setError(null);
    setInvites(null);
  };

  const update = (key: number, change: Partial<DraftRow>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const submit = () => {
    const filled = rows.filter((r) => r.name.trim() || r.email.trim());
    if (!filled.length) return setError("Add at least one person.");
    const users: NewUser[] = [];
    for (const r of filled) {
      if (!r.name.trim() || !r.email.trim()) return setError("Every row needs a name and an email.");
      const limit = r.limit.trim() ? parseInrInput(r.limit) : null;
      if (r.limit.trim() && limit === null) return setError(`Approval limit for ${r.name} is not a rupee amount.`);
      users.push({ name: r.name.trim(), email: r.email.trim(), employeeId: r.employeeId.trim() || undefined, role: r.role, approvalLimitPaise: r.role === "admin" ? null : limit });
    }
    setError(null);
    startTransition(async () => {
      try {
        const res = await addUsers(users);
        setInvites(res.invites);
        onAdded(res.invites);
      } catch (e) {
        setError((e as Error).message);
      }
    });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) reset();
      }}
    >
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{invites ? `Invite links for ${invites.length} ${invites.length === 1 ? "person" : "people"}` : "Add people"}</DialogTitle>
          <DialogDescription>
            {invites ? "Copy each link now and send it to that person." : `Up to ${MAX_ROWS} at once. Nobody gets an email: you send each person their link.`}
          </DialogDescription>
        </DialogHeader>
        {invites ? (
          <>
            <InviteLinks invites={invites} />
            <DialogFooter>
              <Button onClick={reset} variant="outline">
                Add more people
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col gap-2">
              <div className="hidden grid-cols-[1.2fr_1.4fr_0.8fr_0.9fr_0.9fr_2rem] gap-2 text-xs font-medium text-muted-foreground md:grid">
                <span>Name</span>
                <span>Work email</span>
                <span>Employee id</span>
                <span>Role</span>
                <span>Approval limit (₹)</span>
                <span />
              </div>
              {rows.map((r, i) => (
                <div key={r.key} className="grid grid-cols-2 gap-2 md:grid-cols-[1.2fr_1.4fr_0.8fr_0.9fr_0.9fr_2rem]">
                  <Input aria-label={`Name, row ${i + 1}`} placeholder="Asha Rao" value={r.name} onChange={(e) => update(r.key, { name: e.target.value })} autoFocus={i === 0} />
                  <Input aria-label={`Email, row ${i + 1}`} type="email" placeholder="asha.rao@starrhealth.in" value={r.email} onChange={(e) => update(r.key, { email: e.target.value })} />
                  <Input aria-label={`Employee id, row ${i + 1}`} placeholder="Optional" className="font-mono" value={r.employeeId} onChange={(e) => update(r.key, { employeeId: e.target.value })} />
                  <RoleSelect value={r.role} onChange={(role) => update(r.key, { role })} className="w-full" />
                  <Input
                    aria-label={`Approval limit, row ${i + 1}`}
                    inputMode="decimal"
                    placeholder={r.role === "admin" ? "Not used" : "Pilot default"}
                    disabled={r.role === "admin"}
                    className="tabular-nums"
                    value={r.role === "admin" ? "" : r.limit}
                    onChange={(e) => update(r.key, { limit: e.target.value })}
                  />
                  <Button type="button" variant="ghost" size="icon" aria-label={`Remove row ${i + 1}`} disabled={rows.length === 1} onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>
                    <Trash2Icon />
                  </Button>
                </div>
              ))}
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={rows.length >= MAX_ROWS}
                onClick={() => {
                  setRows((list) => [...list, emptyRow(nextKey)]);
                  setNextKey((k) => k + 1);
                }}
              >
                <PlusIcon />
                {rows.length >= MAX_ROWS ? `${MAX_ROWS} rows is the most at once` : "Add another person"}
              </Button>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? "Creating invite links…" : "Create invite links"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

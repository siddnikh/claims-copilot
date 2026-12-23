"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDownIcon, GavelIcon, UndoIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { DecisionBadge } from "@/components/app/decision-badge";
import { ShortcutKeys } from "@/components/app/shortcut-sheet";
import { StatusChip } from "@/components/app/status-chip";
import { submitDecision, type DecisionRequest } from "@/api/decisions";
import { useClaimView } from "@/components/claim/claim-context";
import { LetterDialog } from "@/components/claim/letter-dialog";
import { NoteDialog } from "@/components/claim/note-dialog";
import { OverrideDialog } from "@/components/claim/override-dialog";
import { QueryDialog } from "@/components/claim/query-dialog";
import { Amount } from "@/components/claim/sourced";
import { useShortcuts } from "@/hooks/use-shortcuts";
import { formatDateTime } from "@/lib/format";

const POLL_MS = 4000;
const POLL_LIMIT_MS = 3 * 60_000;

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function DecisionBar() {
  const router = useRouter();
  const view = useClaimView();
  const { data } = view;
  const adj = data.adjudication;
  const d = data.decision;
  const [approveOpen, setApproveOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [queryOpen, setQueryOpen] = useState(false);
  const [referTarget, setReferTarget] = useState<"medical" | "siu" | "lead" | null>(null);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const waitingForSignoff = !!d && d.needsSignoff && !d.signoff;
  const current = d ? data.submissions.at(-1) : undefined;
  const awaitingCore = !!d && !waitingForSignoff && (!!data.pendingPush || !current || current.status === "pending" || (current.status === "submitted" && !current.reconciledAt));
  const now = useNow(!!data.pendingPush);
  const undoLeftMs = data.pendingPush ? new Date(data.pendingPush.runAfter).getTime() - now : 0;

  // The core status chip is live: refresh while the push or the reconcile is still under way.
  const pollStart = useRef<number | null>(null);
  useEffect(() => {
    if (!awaitingCore) {
      pollStart.current = null;
      return;
    }
    pollStart.current ??= Date.now();
    const t = setInterval(() => {
      if (Date.now() - (pollStart.current ?? 0) > POLL_LIMIT_MS) return;
      router.refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [awaitingCore, router]);

  const open = data.checks.filter((c) => !view.openedChecks.has(c.id)).length;
  const canAct = data.viewer.canDecide && data.claim.status === "ready" && !!adj;
  const isMaker = d?.makerId === data.viewer.id;

  const act = async (req: DecisionRequest): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await submitDecision(data.claim.id, req);
      if (res.undoUntil && res.decisionActionId) {
        const id = res.decisionActionId;
        toast.success(res.message, { duration: 10_000, action: { label: "Undo", onClick: () => void act({ action: "undo", decisionActionId: id }) } });
      } else toast.success(res.message);
      router.refresh();
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const approve = () => {
    if (!adj) return;
    setApproveOpen(false);
    void act({ action: "approve", adjudicationId: adj.id });
  };

  const undecided = canAct && !d;
  useShortcuts(
    [
      { combo: "a", handler: () => undecided && adj?.decision !== "query" && !open && setApproveOpen(true) },
      { combo: "o", handler: () => undecided && setOverrideOpen(true) },
      { combo: "q", handler: () => undecided && setQueryOpen(true) },
    ],
    { enabled: undecided },
  );

  if (!adj || data.claim.status !== "ready") return null;
  const letterNeeded = !!d && (d.decision === "partial" || d.decision === "reject" || d.payablePaise < adj.billedPaise);

  // ---- Decided (or waiting for sign-off) ----
  if (d) {
    return (
      <div className="flex flex-col gap-2 border-t bg-background px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <DecisionBadge decision={d.decision} payablePaise={d.decision === "reject" ? null : d.payablePaise} />
          <span className="text-muted-foreground">
            {d.kind === "override" ? "Changed" : "Approved"} by {d.makerName}, {formatDateTime(d.at)}
            {d.signoff && ` · signed off by ${d.signoff.by}, ${formatDateTime(d.signoff.at)}`}
          </span>
          <StatusChip chip={data.chip} className="ml-auto" />
        </div>
        {d.note && (
          <p className="text-xs text-muted-foreground">
            {d.reasonCategory}: &ldquo;{d.note}&rdquo;
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {waitingForSignoff && data.viewer.canSignoff && !isMaker && (
            <>
              <Button size="sm" variant={d.decision === "reject" ? "destructive" : "default"} disabled={busy} onClick={() => act({ action: "signoff", decisionActionId: d.actionId })}>
                <GavelIcon data-icon="inline-start" />
                {d.decision === "reject" ? "Sign off rejection" : "Approve above-limit decision"}
              </Button>
              <NoteDialog
                claimId={data.claim.id}
                trigger={<Button size="sm" variant="outline" />}
                triggerLabel="Return with a note"
                title="Return to the officer"
                description="The decision is withdrawn and the officer sees your note."
                placeholder="What should the officer check or change?"
                submitLabel="Return"
                build={(note) => ({ action: "return", decisionActionId: d.actionId, note })}
              />
            </>
          )}
          {waitingForSignoff && (isMaker || !data.viewer.canSignoff) && (
            <p className="text-sm text-muted-foreground">
              {d.signoffReason === "approval_limit" ? "Above the approval limit: waiting for a team lead's approval." : "Waiting for a team lead's sign-off (Claims Review Committee)."}{" "}
              {isMaker && data.viewer.canSignoff && "Another team lead must sign it off."}
            </p>
          )}
          {waitingForSignoff && isMaker && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act({ action: "undo", decisionActionId: d.actionId })}>
              Withdraw
            </Button>
          )}
          {data.pendingPush && undoLeftMs > 0 && (isMaker || d.signoff?.by === data.viewer.name) && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => act({ action: "undo", decisionActionId: d.actionId })}>
              <UndoIcon data-icon="inline-start" />
              Undo ({Math.ceil(undoLeftMs / 1000)} s)
            </Button>
          )}
          {letterNeeded && !waitingForSignoff && (
            <LetterDialog
              claimId={data.claim.id}
              claimRef={data.claim.externalId}
              trigger={<Button size="sm" variant="outline" />}
            />
          )}
          {data.viewer.canReopen && !data.pendingPush && !waitingForSignoff && (
            <>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setReopenOpen(true)}>
                Reopen
              </Button>
              <NoteDialog
                claimId={data.claim.id}
                open={reopenOpen}
                onOpenChange={setReopenOpen}
                title="Reopen this claim"
                description={
                  data.submissions.length
                    ? "The decision already sent to the core stays on record. A new decision is sent as an amendment with its own request id."
                    : "The decision is withdrawn and the claim can be decided again."
                }
                placeholder="Why does the decision need to change?"
                submitLabel="Reopen"
                build={(note) => ({ action: "reopen", note })}
              />
            </>
          )}
        </div>
      </div>
    );
  }

  // ---- Undecided ----
  if (!canAct) {
    return (
      <div className="flex items-center gap-2 border-t px-4 py-3 text-sm text-muted-foreground">
        <StatusChip chip={data.chip} />
        <span>{data.viewer.role === "admin" ? "Admins can view claims but not decide them." : "Not decided yet."}</span>
        {data.viewer.canReopen && data.submissions.length > 0 && <span>Reopened: an officer can decide it again.</span>}
      </div>
    );
  }

  const proposalIsQuery = adj.decision === "query";
  const proposalIsReject = adj.decision === "reject";
  return (
    <div className="flex flex-col gap-2 border-t bg-background px-4 py-3">
      {data.openQuery && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 px-3 py-2 text-sm">
          <span>
            Awaiting documents from the {data.openQuery.recipient} since {formatDateTime(data.openQuery.at)} ({data.openQuery.items.length} items).
          </span>
          <Button size="xs" variant="outline" className="ml-auto" disabled={busy} onClick={() => act({ action: "documents_received", note: "" })}>
            Documents received
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Proposed:</span>
          {proposalIsReject ? <span className="font-medium text-destructive">Rejection, needs sign-off</span> : <DecisionBadge decision={adj.decision} />}
          {!proposalIsQuery && !proposalIsReject && (
            <span className="tabular-nums">
              <Amount paise={adj.payablePaise} className="font-medium" /> of <Amount paise={adj.billedPaise} />
            </span>
          )}
        </span>
        {!proposalIsQuery && (
          <Popover open={approveOpen} onOpenChange={(o) => setApproveOpen(o && open === 0)}>
            <PopoverTrigger
              render={
                <Button size="sm" variant={proposalIsReject ? "destructive" : "default"} disabled={busy || open > 0} title={open > 0 ? `Open the ${open} items above first.` : undefined} />
              }
            >
              {proposalIsReject ? (
                "Agree: send for sign-off"
              ) : (
                <>
                  Approve <Amount paise={adj.payablePaise} />
                </>
              )}
              <Kbd className="ml-1 hidden sm:inline-flex">A</Kbd>
            </PopoverTrigger>
            <PopoverContent className="w-80" align="end">
              <PopoverHeader>
                <PopoverTitle>{proposalIsReject ? "Send this rejection for sign-off?" : `Approve ${adj.decision === "partial" ? "partial payment" : "payment"} of the amount shown?`}</PopoverTitle>
                <PopoverDescription>
                  {proposalIsReject ? (
                    "Nothing is payable. A team lead must sign it off before it is sent to the core."
                  ) : (
                    <>
                      <Amount paise={adj.payablePaise} className="font-medium text-foreground" /> of <Amount paise={adj.billedPaise} />. You have 10 seconds to undo before it is sent to the core.
                    </>
                  )}
                </PopoverDescription>
              </PopoverHeader>
              <div
                className="flex justify-end gap-2"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    approve();
                  }
                }}
              >
                <Button size="sm" variant="outline" onClick={() => setApproveOpen(false)}>
                  Cancel
                </Button>
                <Button size="sm" autoFocus onClick={approve} variant={proposalIsReject ? "destructive" : "default"}>
                  Confirm <ShortcutKeys combo="mod+enter" />
                </Button>
              </div>
            </PopoverContent>
          </Popover>
        )}
        <Button size="sm" variant={proposalIsQuery ? "default" : "outline"} onClick={() => setOverrideOpen(true)} disabled={busy}>
          {proposalIsQuery ? "Decide…" : "Change…"}
          <Kbd className="ml-1 hidden sm:inline-flex">O</Kbd>
        </Button>
        <Button size="sm" variant="outline" onClick={() => setQueryOpen(true)} disabled={busy}>
          Raise query
          <Kbd className="ml-1 hidden sm:inline-flex">Q</Kbd>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" variant="ghost" />}>
            Refer
            <ChevronDownIcon data-icon="inline-end" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setReferTarget("medical")}>Medical officer review</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setReferTarget("siu")}>SIU investigation</DropdownMenuItem>
            <DropdownMenuItem onClick={() => setReferTarget("lead")}>Team lead (high value)</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {open > 0 && !proposalIsQuery && <p className="text-xs text-warning">Open the {open} {open === 1 ? "item" : "items"} under &ldquo;Check before approving&rdquo; first.</p>}
      {overrideOpen && <OverrideDialog open={overrideOpen} onOpenChange={setOverrideOpen} onSave={act} />}
      {queryOpen && <QueryDialog open={queryOpen} onOpenChange={setQueryOpen} />}
      {referTarget && (
        <NoteDialog
          claimId={data.claim.id}
          open
          onOpenChange={(o) => !o && setReferTarget(null)}
          title={referTarget === "siu" ? "Refer to the investigation unit (SIU)" : referTarget === "medical" ? "Refer to a medical officer" : "Refer to a team lead"}
          description="The claim stays assigned to you and shows the referral."
          placeholder="What should they look at?"
          submitLabel="Refer"
          build={(note) => ({ action: "refer", target: referTarget, note })}
        />
      )}
    </div>
  );
}

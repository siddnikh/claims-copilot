"use client";

import { useEffect, useRef, useState } from "react";
import { ShieldAlertIcon } from "lucide-react";
import { heartbeat, signOut } from "@/api/auth";
import { ApiError } from "@/api/client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ABSOLUTE_SESSION_MS, formatCountdown, idleStage, shouldHeartbeat, type IdleStage } from "@/lib/auth/idle";

const LAST_INPUT_KEY = "cc-last-input";
const ACTIVITY_EVENTS = ["keydown", "pointerdown", "pointermove", "wheel", "touchstart", "scroll"] as const;

function readShared(): number {
  try {
    return Number(localStorage.getItem(LAST_INPUT_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeShared(t: number) {
  try {
    localStorage.setItem(LAST_INPUT_KEY, String(t));
  } catch {}
}

function goToSignIn(reason: "idle" | "expired" | "ended") {
  const next = window.location.pathname + window.location.search;
  // A full page load on purpose: it drops every claim held in client memory.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/sign-in?reason=${reason}&next=${encodeURIComponent(next)}`);
}

// Warns at 28 minutes without input and signs out at 30 (UX spec 5.2). Input is shared across tabs through
// localStorage, so reading in one tab keeps the others open. The server enforces the same limits on its own.
export function IdleLock({ authAt }: { authAt: number }) {
  const [stage, setStage] = useState<IdleStage>({ stage: "active" });
  const lastInput = useRef(0);
  const lastHeartbeat = useRef(0);
  const lastShared = useRef(0);
  const stageRef = useRef<IdleStage["stage"]>("active");
  const ending = useRef(false);

  useEffect(() => {
    const start = Date.now();
    lastInput.current = start;
    lastHeartbeat.current = start;
    lastShared.current = start;
    writeShared(start);

    const onActivity = () => {
      // While the warning is open only the "Stay signed in" button counts, so a stray mouse move can't dismiss it.
      if (stageRef.current !== "active") return;
      const now = Date.now();
      lastInput.current = now;
      if (now - lastShared.current > 5000) {
        lastShared.current = now;
        writeShared(now);
      }
    };

    const end = (reason: "idle" | "expired" | "ended") => {
      if (ending.current) return;
      ending.current = true;
      signOut(reason === "idle" ? "idle" : "user")
        .catch(() => {})
        .finally(() => goToSignIn(reason));
    };

    const tick = () => {
      const now = Date.now();
      if (now - authAt >= ABSOLUTE_SESSION_MS) return end("expired");
      const last = Math.max(lastInput.current, readShared());
      const next = idleStage(last, now);
      stageRef.current = next.stage;
      setStage(next);
      if (next.stage === "locked") return end("idle");
      if (next.stage === "active" && shouldHeartbeat(last, lastHeartbeat.current, now)) {
        lastHeartbeat.current = now;
        heartbeat().catch((e) => {
          if (e instanceof ApiError && e.status === 401) end("ended");
        });
      }
    };

    for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, onActivity, { passive: true, capture: true });
    const timer = window.setInterval(tick, 1000);
    return () => {
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, onActivity, { capture: true });
      window.clearInterval(timer);
    };
  }, [authAt]);

  const stay = () => {
    const now = Date.now();
    lastInput.current = now;
    lastHeartbeat.current = now;
    lastShared.current = now;
    writeShared(now);
    stageRef.current = "active";
    setStage({ stage: "active" });
    heartbeat().catch((e) => {
      if (e instanceof ApiError && e.status === 401) goToSignIn("ended");
    });
  };

  const signOutNow = () => {
    ending.current = true;
    signOut("user")
      .catch(() => {})
      .finally(() => goToSignIn("idle"));
  };

  return (
    <AlertDialog open={stage.stage === "warning"}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogMedia>
            <ShieldAlertIcon />
          </AlertDialogMedia>
          <AlertDialogTitle>Still there?</AlertDialogTitle>
          <AlertDialogDescription>
            You&apos;ll be signed out in{" "}
            <span className="font-medium text-foreground tabular-nums" aria-live="polite">
              {stage.stage === "warning" ? formatCountdown(stage.remainingMs) : "0:00"}
            </span>{" "}
            to protect claim data. Anything you were typing stays in this tab.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={signOutNow}>Sign out now</AlertDialogCancel>
          <AlertDialogAction onClick={stay} autoFocus>
            Stay signed in
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

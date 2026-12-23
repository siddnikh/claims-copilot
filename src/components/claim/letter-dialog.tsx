"use client";

import { useEffect, useState, type ReactElement } from "react";
import { CopyIcon, DownloadIcon, FileTextIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { previewLetter, type LetterRequest } from "@/api/claim-view";
import type { Letter } from "@/lib/letters";

export function downloadLetter(letter: Letter, claimRef: string) {
  const blob = new Blob([letter.markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${claimRef}-${letter.kind}-letter.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function copyLetter(letter: Letter) {
  try {
    await navigator.clipboard.writeText(letter.markdown);
    toast.success("Letter copied. Paste it into the usual member channel.");
  } catch {
    toast.error("Couldn't copy: your browser blocked the clipboard. Use Download instead.");
  }
}

export function LetterPreview({ letter }: { letter: Letter }) {
  return (
    <ScrollArea className="h-[50vh] rounded-md border">
      <pre className="p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap">{letter.markdown}</pre>
    </ScrollArea>
  );
}

type State = { status: "loading" } | { status: "ready"; letter: Letter } | { status: "error"; error: string };

// The deduction or rejection statement the member must receive (legal review F3). Nothing is sent from here.
export function LetterDialog({ claimId, claimRef, trigger }: { claimId: string; claimRef: string; trigger: ReactElement }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const body: LetterRequest = { kind: "settlement" };
    previewLetter(claimId, body, ctrl.signal)
      .then((r) => setState({ status: "ready", letter: r.letter }))
      .catch((e) => {
        if ((e as Error).name !== "AbortError") setState({ status: "error", error: (e as Error).message });
      });
    return () => ctrl.abort();
  }, [open, claimId]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setState({ status: "loading" });
      }}
    >
      <DialogTrigger render={trigger}>
        <FileTextIcon data-icon="inline-start" />
        Member letter
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Member letter</DialogTitle>
          <DialogDescription>Every deduction with its clause, quoted word for word. The pilot does not send email: copy or download it into the usual channel.</DialogDescription>
        </DialogHeader>
        {state.status === "loading" && <Skeleton className="h-[50vh] w-full" />}
        {state.status === "error" && <p className="rounded-md border border-warning/40 p-3 text-sm">{state.error}</p>}
        {state.status === "ready" && <LetterPreview letter={state.letter} />}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
          {state.status === "ready" && (
            <>
              <Button variant="outline" onClick={() => copyLetter(state.letter)}>
                <CopyIcon data-icon="inline-start" />
                Copy
              </Button>
              <Button onClick={() => downloadLetter(state.letter, claimRef)}>
                <DownloadIcon data-icon="inline-start" />
                Download
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

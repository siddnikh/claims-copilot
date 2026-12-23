import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";

export function EventDetails({ payload, seq, hash, type }: { payload: unknown; seq: number; hash: string | null; type: string }) {
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="ghost" size="sm" className="h-7 text-xs" />}>Details</PopoverTrigger>
      <PopoverContent align="end" className="w-[28rem] max-w-[90vw]">
        <dl className="grid grid-cols-[5rem_1fr] gap-x-2 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Type</dt>
          <dd className="font-mono">{type}</dd>
          <dt className="text-muted-foreground">Position</dt>
          <dd className="tabular-nums">#{seq}</dd>
          <dt className="text-muted-foreground">Hash</dt>
          <dd className="truncate font-mono" title={hash ?? undefined}>
            {hash ?? "none"}
          </dd>
        </dl>
        <pre className="max-h-80 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-all">{JSON.stringify(payload, null, 2)}</pre>
      </PopoverContent>
    </Popover>
  );
}

import { Badge } from "@/components/ui/badge";
import { MarkdownDocument } from "./markdown-document";

export function LegalPage({ source }: { source: string }) {
  return (
    <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6 sm:py-14">
      <Badge variant="outline" className="mb-6">
        Draft, not legal advice
      </Badge>
      <MarkdownDocument source={source} />
    </main>
  );
}

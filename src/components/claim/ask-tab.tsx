import { MessageSquareTextIcon } from "lucide-react";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";

// Placeholder until the grounded chat panel (src/components/claim-chat/panel) is merged.
export function AskTab() {
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MessageSquareTextIcon />
        </EmptyMedia>
        <EmptyTitle>Ask is not available yet</EmptyTitle>
        <EmptyDescription>
          You will be able to ask questions about this claim&apos;s documents here, with every answer citing its page or clause. Answers help you read the file. They do not change the payable or the
          decision.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

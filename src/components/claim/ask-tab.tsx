"use client";

import { ClaimChatPanel } from "@/components/claim-chat/panel";
import { useClaimView } from "@/components/claim/claim-context";

export function AskTab() {
  const { data, selectPage } = useClaimView();
  return <ClaimChatPanel claimId={data.claim.id} onOpenPage={(pageId) => selectPage(pageId)} className="h-full min-h-[480px]" />;
}

"use client";

import { createContext, useContext } from "react";
import type { ClaimViewData } from "@/components/claim/types";

export type ClaimTab = "summary" | "lines" | "fraud" | "identity" | "history" | "chat";
export const CLAIM_TABS: ClaimTab[] = ["summary", "lines", "fraud", "identity", "history", "chat"];

export type Highlight = { kind: "field"; name: string } | { kind: "line"; position: number } | null;

export type ClaimViewApi = {
  data: ClaimViewData;
  pageId: string | null;
  highlight: Highlight;
  tab: ClaimTab;
  lineFilter: { positions: number[]; label: string } | null;
  disputed: Set<number>;
  openedChecks: Set<string>;
  selectPage: (pageId: string, highlight?: Highlight) => void;
  showLines: (positions: number[], label: string) => void;
  clearLineFilter: () => void;
  setTab: (tab: ClaimTab) => void;
  toggleDisputed: (position: number) => void;
  markCheck: (id: string) => void;
};

export const ClaimViewContext = createContext<ClaimViewApi | null>(null);

export function useClaimView(): ClaimViewApi {
  const ctx = useContext(ClaimViewContext);
  if (!ctx) throw new Error("useClaimView must be used inside the claim view");
  return ctx;
}

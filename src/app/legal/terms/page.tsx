import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "@/components/legal/legal-page";

const source = readFileSync(path.join(process.cwd(), "docs/legal/officer-terms.md"), "utf8");

export const metadata: Metadata = {
  title: "Terms of use for officers (draft) | Starr Claims Copilot",
  description: "Draft terms of use for Starr Health staff using the Claims Copilot workbench.",
};

export default function TermsPage() {
  return <LegalPage source={source} />;
}

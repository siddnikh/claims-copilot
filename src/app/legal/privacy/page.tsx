import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "@/components/legal/legal-page";

const INTERNAL_NOTE = "## Pilot processing note";
const full = readFileSync(path.join(process.cwd(), "docs/legal/privacy-notice.md"), "utf8");
const source = full.includes(INTERNAL_NOTE) ? full.slice(0, full.indexOf(INTERNAL_NOTE)) : full;

export const metadata: Metadata = {
  title: "Privacy notice (draft) | Starr Claims Copilot",
  description: "Draft notice on how Starr Health uses claim documents.",
};

export default function PrivacyPage() {
  return <LegalPage source={source} />;
}

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const stages = [
  ["Ingest", "Files are downloaded, stored in Mumbai, and split into pages. Each page is queued separately, with retries."],
  ["Read", "A vision model classifies each page and extracts patient, dates, diagnosis and bill lines."],
  ["Adjudicate", "Deterministic rules compute the payable amount line by line, citing the policy clause for each deduction."],
  ["Check", "Fraud checks look for duplicate bills, impossible dates, totals that don't add up, and identity mismatches."],
  ["Decide", "An officer reviews every number against its source page, then approves or overrides with a reason."],
  ["Sync", "Decisions are pushed to the core SOAP system idempotently and reconciled."],
];

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-8 px-6 py-16">
      <header className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">Starr Health · Claims copilot</p>
        <h1 className="text-3xl font-semibold tracking-tight">Every payable amount, traced to its page and its clause.</h1>
        <p className="max-w-2xl text-muted-foreground">
          The copilot reads hospital bills, discharge summaries, prescriptions and ID cards, then applies the policy wording. It
          shows the officer a decision they can verify line by line. Only the reading of documents uses a model. Every rupee is
          computed by deterministic rules.
        </p>
      </header>
      <section className="grid gap-4 sm:grid-cols-2">
        {stages.map(([title, body], i) => (
          <Card key={title}>
            <CardHeader>
              <CardTitle className="text-base">
                {i + 1}. {title}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-muted-foreground">{body}</CardContent>
          </Card>
        ))}
      </section>
    </main>
  );
}

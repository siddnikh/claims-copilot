import Link from "next/link";
import { Brand } from "@/components/app/brand";
import { SiteFooter } from "@/components/app/site-footer";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatInr } from "@/lib/format";

const stages = [
  ["Ingest", "Files are downloaded, stored in Mumbai, and split into pages. Each page is queued separately, with retries."],
  ["Read", "A vision model classifies each page and extracts patient, dates, diagnosis and bill lines."],
  ["Adjudicate", "Deterministic rules compute the payable amount line by line, citing the policy clause for each deduction."],
  ["Check", "Fraud checks look for duplicate bills, impossible dates, totals that don't add up, and identity mismatches."],
  ["Decide", "An officer reviews every number against its source page, then approves or overrides with a reason."],
  ["Sync", "Decisions are pushed to the core SOAP system idempotently and reconciled."],
];

// Gold claim CLM013 (Senior Care, cataract), from data/gold/annotations/CLM013.json.
const example = {
  claim: "CLM013",
  summary: "Senior Care, sum insured ₹3,00,000 · Cataract surgery, 1 night · Patient aged 75",
  billedPaise: 8_450_000,
  steps: [
    { label: "Non-payable: diet charges for attendant", clause: "5.1", deltaPaise: -60_000 },
    { label: "Room rent ₹4,500/day is within the ₹5,000/day limit", clause: "4.1", deltaPaise: 0 },
    { label: "Cataract sub-limit: ₹30,000 per eye", clause: "4.3", deltaPaise: -5_390_000 },
    { label: "Co-pay 20% for Senior Care, applied last", clause: "6.1", deltaPaise: -600_000 },
  ],
};
const payablePaise = example.billedPaise + example.steps.reduce((sum, s) => sum + s.deltaPaise, 0);

export default function Home() {
  return (
    <div className="flex min-h-svh flex-col">
      <header className="mx-auto flex h-14 w-full max-w-4xl items-center justify-between px-6">
        <Brand />
        <Link href="/sign-in" className={buttonVariants({ variant: "outline" })}>
          Sign in
        </Link>
      </header>
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-10 px-6 pt-10 pb-16">
        <section className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">Starr Health · Claims copilot</p>
          <h1 className="text-3xl font-semibold tracking-tight">Every payable amount, traced to its page and its clause.</h1>
          <p className="max-w-2xl text-muted-foreground">
            The copilot reads hospital bills, discharge summaries, prescriptions and ID cards, then applies the policy wording. It shows the
            officer a decision they can verify line by line. Models read documents and answer narrow policy questions with a quoted clause.
            Every rupee is computed by deterministic rules.
          </p>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Where data lives: documents and decisions are stored in Mumbai. Page reading currently uses a model hosted outside India, so
            this pilot runs on synthetic claims only.{" "}
            <a
              href="https://github.com/siddnikh/claims-copilot/blob/main/docs/data-residency.md"
              className="text-primary underline-offset-4 hover:underline"
            >
              Read the data residency plan
            </a>
            .
          </p>
        </section>

        <section aria-labelledby="example-title" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="example-title" className="text-lg font-semibold tracking-tight">
              How one claim gets from the bill to the payable
            </h2>
            <p className="text-sm text-muted-foreground">
              <span className="font-mono">{example.claim}</span> · {example.summary}
            </p>
          </div>
          <Card>
            <CardContent>
              <table className="w-full text-sm">
                <caption className="sr-only">Payable calculation for claim {example.claim}</caption>
                <thead className="sr-only">
                  <tr>
                    <th scope="col">Step</th>
                    <th scope="col">Clause</th>
                    <th scope="col">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  <tr>
                    <td className="py-2">Billed, as printed on the hospital bill</td>
                    <td />
                    <td className="py-2 text-right tabular-nums">{formatInr(example.billedPaise)}</td>
                  </tr>
                  {example.steps.map((s) => (
                    <tr key={s.label}>
                      <td className="py-2 text-muted-foreground">{s.label}</td>
                      <td className="px-3 py-2">
                        <span className="rounded border px-1.5 py-0.5 font-mono text-xs text-muted-foreground">{s.clause}</span>
                      </td>
                      <td className="py-2 text-right tabular-nums">{s.deltaPaise === 0 ? "No cut" : formatInr(s.deltaPaise)}</td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td className="py-2">Payable</td>
                    <td />
                    <td className="py-2 text-right tabular-nums">{formatInr(payablePaise)}</td>
                  </tr>
                </tbody>
              </table>
            </CardContent>
          </Card>
          <p className="text-sm text-muted-foreground">
            In the workbench each row opens the bill lines and the verbatim clause behind it, and each line opens the page it was read from.
          </p>
        </section>

        <section aria-labelledby="stages-title" className="flex flex-col gap-3">
          <h2 id="stages-title" className="text-lg font-semibold tracking-tight">
            What happens to a claim
          </h2>
          <ol className="grid gap-4 sm:grid-cols-2">
            {stages.map(([title, body], i) => (
              <li key={title}>
                <Card className="h-full">
                  <CardHeader>
                    <CardTitle className="flex items-baseline gap-2 text-base">
                      <span aria-hidden className="text-sm text-muted-foreground tabular-nums">
                        {i + 1}
                      </span>
                      {title}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="text-sm text-muted-foreground">{body}</CardContent>
                </Card>
              </li>
            ))}
          </ol>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

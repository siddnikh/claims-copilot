# Frontend

## Stack
- Next.js 16 App Router, React 19, TypeScript.
- Tailwind CSS v4 and shadcn components (`src/components/ui`, Base UI primitives).
- Read `node_modules/next/dist/docs/` before using Next APIs: this Next version differs from older training data (e.g. `RouteContext`, `LayoutProps` globals and async `params`).

## Structure
- `src/app/page.tsx`: overview page (what the system does).
- `src/app/api/`: route handlers (eval hook, job runner).
- `src/app/(app)/`: signed-in workbench behind the top-bar shell (`layout.tsx`). Every page wraps its session-reading body in its own `<Suspense>` (cacheComponents validates client navigations per segment).
- Auth: `src/lib/auth/dal.ts` is the only authorisation boundary. Pages call `verifySession()` / `requireCapability()`; route handlers call `authorize(request, { capability })`. `src/proxy.ts` only redirects optimistically.
- Shared workbench components live in `src/components/app/` (`StatusChip`, `DecisionBadge`, `ConfidenceBand`, `SlaChip`, `PageHeader`, `PageSkeleton`); keyboard shortcuts go through `src/hooks/use-shortcuts.ts`.
- Frontend API callers go in `src/api/<area>.ts` (e.g. `src/api/claims.ts`), one function per call.

## Conventions
- Server Components read from the database through `src/lib`; client components call `src/api/*`.
- Money is integer paise; format with `formatInr` from `src/lib/money.ts`.
- Shared helpers go in `src/lib/utils.ts` or a topical `src/lib/*.ts`.

## Key screens (planned)
- Queue: claims with status, progress, decision, payable, fraud flags, age.
- Claim view: pages with their classification, extracted fields linked to source pages, line-by-line adjudication with clauses, fraud evidence, approve or override with a reason, audit trail.
- Metrics: turnaround per stage, override rate.

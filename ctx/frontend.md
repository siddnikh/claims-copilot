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

## Key screens
- Queue `/claims` (and intake `/claims/new`): status, progress, decision, payable, signals, 15-day clock, assignment.
- Claim view `/claims/[id]`: page rail, page viewer with source boxes, tabs Summary, Lines, Signals, Identity, History, Ask; decision bar.
- Metrics `/metrics` with drill-down `/metrics/claims`; audit log `/audit`; users `/admin/users`.
- Screen spec: `docs/reviews/ux.md` section 3. Overview of the screens: `docs/architecture.md` component 5.

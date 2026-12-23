# Design

## Feel
A calm, dense, professional work tool for people who process claims all day. Trust comes from showing sources, not from decoration.

## Visual direction
shadcn (base-nova style, neutral base) with one accent colour: T3 Code's royal blue at oklch hue 264 (`--primary`, light and dark in `src/app/globals.css`). No gradients. Tabular numbers for money. INR formatted en-IN (₹1,23,456) through `formatInr`; dates as "14 Dec 2026" in India time through `src/lib/format.ts`.

Status colours (`success`, `warning`, `destructive`, each with `-muted`) are only text, icons, outlines and small tinted badges, always paired with an icon or word. Partial decisions are neutral, not warnings. Every claim shows exactly one `StatusChip`.

## Tone of voice
Plain and specific. "Room rent capped at ₹5,000/day (clause 4.1)" rather than "Adjustment applied".

## UX principles
- Every number shows where it came from: source page and policy clause.
- Status is always visible: queued, processing with progress, ready, failed with the reason.
- An override always requires a reason and is logged.
- Keyboard-friendly queue for officers.

## Status
The workbench UI is not designed yet. Run a TasteLab round before building it.

## Decisions
- Charts use the chart tokens only: `chart-1` for the main series, `chart-1` to `chart-4` (one hue, four steps) for stacked stages, `chart-5` for comparison. `destructive` marks only values over the 15-day limit. Bar animation is off.
- Every metric renders with its claim list one click away (`/metrics/claims?metric=...`), and a "How this is calculated" popover in plain words.
- Chat answers render citations as chips: page chips (file icon, `p.5`) open the page; clause chips (scale icon, `4.1`) open the verbatim wording.

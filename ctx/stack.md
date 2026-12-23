# Stack

## Decisions
- Runtime/PM: Bun. Mandate: one fast tool for install, scripts and tests.
- Framework: Next.js 16 + TypeScript. Mandate, and API routes plus UI ship as one deploy.
- UI: shadcn + Tailwind v4. House standard.
- Database: Postgres (Neon in AWS ap-south-1, Mumbai, in production; Docker Postgres locally). Vercel functions have no persistent disk, so SQLite is out. Postgres also stores the raw document bytes, keeping all claim data in the Mumbai region.
- ORM: Prisma 7 with the pg driver adapter. House standard.
- Queue: QStash delivering job ids, with job state in Postgres. QStash is not hosted in India, so its messages carry only job ids, never claim data.
- LLM: Anthropic API directly, model `claude-opus-5-5`. This is the fastest path. Inference does not run in India; that residency gap and the in-region path (a Mumbai-hosted model endpoint) are documented in the rollout plan.
- Rules: deterministic TypeScript, versioned. No LLM arithmetic.

## Deploy target
Vercel, function region bom1 (Mumbai), with Neon Postgres in Mumbai and QStash. Not deployed yet: needs a Vercel project, a Neon database, a QStash token and an Anthropic key.

## Constraints
- Functions have a time limit (`maxDuration` 300 s on job routes), so work is split into per-page jobs.
- The eval hook's request and response shapes are fixed by the graders.
- The repository must be public.
- On-prem: Docker Compose install in `docker-compose.onprem.yml` and `Dockerfile` (`make onprem-up`, see `docs/onprem.md`). Keep everything runnable as plain Node/Bun processes against Postgres, with no QStash.

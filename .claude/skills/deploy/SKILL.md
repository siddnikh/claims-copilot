---
name: deploy
description: Deploy this project to its chosen target (recorded in ctx/stack.md) — pre-flight checks, env var verification, the deploy itself, live verification, and a known rollback path. Use whenever the user says "deploy", "ship to prod", "push this live", "release", "go live", "put this on the internet", or after a PR merges and the change needs to reach production.
---

# Deploy

Get the current state of the project live, verify it actually works in production, and know how to undo it. A deploy isn't done when the CLI exits green — it's done when you've seen the live app work.

## 1. Read ctx/stack.md first

`ctx/stack.md` records the deploy target chosen at kickoff (Vercel, Railway, Fly.io, a VPS, whatever) and the deployment decisions and tradeoffs that came with it. Read it before touching anything — it is the source of truth, and it exists precisely so nobody has to rediscover these decisions.

Pay attention to recorded caveats. The classic: **local SQLite does not survive serverless deploys** — if stack.md says the app uses bun:sqlite and the target is Vercel or similar, the database decision (Turso/libSQL, hosted Postgres) should be recorded there too. If stack.md is silent on the deploy target, stop and ask the user rather than assuming one; then record the answer (step 6).

This skill is target-agnostic on purpose: adapt every step below to whatever stack.md says.

## 2. Prefer `make deploy` — create it if missing

Check the root `Makefile` for a `deploy` target and use it if it exists — the Makefile is the repo's single entry point and the target encodes the right flags.

If there's no `deploy` target, **add one as part of this run**. Figure out the correct command for the target platform (e.g. `vercel --prod`, `railway up`, `fly deploy`), put it in the Makefile, and deploy through it. This costs two minutes now and makes every future deploy one command — DX compounds.

## 3. Pre-flight checks

Two things kill first deploys, and both are checkable before you spend the round-trip:

**The build.** Run `make check` (or `make test` / the build target) locally. If the build or checks fail locally they will fail remotely, only slower. Fix or flag before deploying — never deploy known-red.

**Env vars and secrets.** Missing env vars are the number-one first-deploy failure, and they fail *after* the deploy, at runtime, which is the worst time. Before deploying:

1. Enumerate what the app actually needs — check `.env.example`, `.env.local`, and code that reads `process.env` / `Bun.env`.
2. Confirm each one exists **on the target** using the platform's CLI (e.g. `vercel env ls`, `railway variables`, `fly secrets list`).
3. Set anything missing (ask the user for secret values — never invent them) before deploying, not after the app crashes.

## 4. Deploy

Run `make deploy`. Watch the output for the deployed URL and any warnings. If the platform builds remotely, wait for the build to finish — a triggered deploy is not a completed deploy.

## 5. Verify live — actually

A green CLI exit means the platform accepted the deploy, not that the app works. Verify like a user would:

- Hit the deployed URL (`curl -I` for a pulse, then fetch the actual page/endpoint).
- Exercise the core flow — whatever `ctx/vision.md` says the product fundamentally does. For an API, hit the main endpoint and check the response body; for a web app, fetch key routes and confirm real content (not an error page with a 200 status).
- Check the platform's logs for startup errors (`vercel logs`, `railway logs`, `fly logs`) if anything looks off.

Only after this passes do you tell the user it shipped. If verification fails, that's a failed deploy — say so, check logs, and either fix or roll back.

## 6. Know the rollback story — and print it

Before (not after) declaring success, establish how to undo this deploy on this platform, and print it to the user alongside the live URL:

- **Vercel**: promote the previous deployment (`vercel rollback` or re-promote from the dashboard).
- **Railway / Fly.io**: redeploy the previous image/release (`fly releases` + `fly deploy --image ...`, Railway rollback in dashboard).
- **Generic**: `git revert` the offending commit and deploy again — always works, slightly slower.

A deploy you can't cheaply undo makes people afraid to ship; a known rollback path is what keeps deploy frequency high.

## 7. First deploy? Record it in ctx/stack.md

If this was the project's first deploy — or anything about the setup changed — update `ctx/stack.md` with:

- the live URL
- any setup discoveries (env vars that had to be created, platform quirks, build settings, the rollback command that applies here)

Write it as short declarative statements of current truth. Future sessions (and future deploys) start from stack.md; ten seconds of recording now saves rediscovering it every time.

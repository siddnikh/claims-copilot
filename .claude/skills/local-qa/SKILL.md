---
name: local-qa
description: Bring the ENTIRE system up locally so the human can manually QA a specific feature — infra, database, backend, web frontend, mobile, seeded test data, everything — and hand over URLs, credentials, and exact steps to reach the feature. Does all the work; the human never touches a terminal. Use whenever the user says "QA", "let me test X", "let me try the feature", "get the system running", "spin everything up", "set up for testing", "make this testable locally", "I want to click through it", or has just finished implementing something and wants to see it work.
---

# Local QA

Get the human from "let me QA the checkout flow" to actually clicking through the checkout flow — without them touching a terminal. Everything in between is your job: infra, servers, frontends, database contents, and proof that the path works.

The deliverable is not "servers are up." The deliverable is **"the feature is testable, here's exactly how to reach it."** Every step below serves that bar.

## 1. Understand the target

Find out WHICH feature is under test before starting anything. Usually it's in the request ("let me QA checkout") or obvious from the session (you just built it). If it's genuinely unclear, ask — one question, not an interview.

The target shapes everything downstream: a mobile-only feature means Expo must come up and web might not need to; an admin feature means an admin account must exist; a checkout flow means products, a cart-capable user, and maybe a payment sandbox. Spinning up "everything, generically" wastes time on services that don't matter and — worse — skips the seed data that makes the feature reachable.

## 2. Discover the system

Read the operation surface before operating:

- **The root `Makefile`** — it is the repo's single entry point. `make help` (or reading the file) tells you how this project starts its db, backend, web, and mobile. Use these targets over raw commands: they encode env loading, flags, and ordering that raw invocations miss.
- **`ctx/stack.md`, `ctx/backend.md`, `ctx/frontend.md`** — services, ports, dependencies, how the pieces talk to each other, where env vars and seeds live.

Don't guess the service topology when it's written down. Guessed ports and invented start commands are the slow path: they fail in ways that look like broken code when the only thing broken is your map of the system. If the docs and the Makefile disagree, the Makefile is the ground truth (it's what actually runs) — and note the drift to the user so `ctx/` can be fixed.

## 3. Check what's already running

Probe before starting anything. For each service the feature needs:

```bash
lsof -nP -iTCP:<port> -sTCP:LISTEN     # who owns the port?
curl -s http://localhost:<port>/health  # is it actually healthy?
```

(Adjust the health path to whatever the backend exposes; even hitting `/` and getting any HTTP response proves liveness.)

Never blindly start a service whose port is occupied. A second instance fighting over a port produces the most confusing local failures there are: the new process dies or half-binds, requests land on a stale instance running old code, and the human QAs something that isn't the feature. Instead:

- **Occupied and healthy?** Reuse it. But if the code under test changed since that process started (you just implemented the feature this session), restart it — a healthy stale server is worse than a dead one, because it *looks* like the feature doesn't work.
- **Occupied by something else** (another project, a zombie)? Tell the user what's squatting and ask before killing it. It might be theirs.
- **Free?** It's yours to start.

Keep a running list of what was already up versus what you start — you'll need it for cleanup in step 8.

## 4. Start everything needed, in dependency order

Order matters because each layer needs the one below it at boot: backends connect to the database on startup, frontends often proxy to the backend. Start in this order, verifying each layer before the next:

1. **Infra** — database, docker services, queues (`make db`, `make infra`, `docker compose up -d`, whatever the Makefile offers). Run pending migrations if the project has a target for it — an unmigrated schema is one of the two most common boot killers (see failure handling).
2. **Backend / API** — after the db answers.
3. **Web frontend** — after the API answers.
4. **Mobile (Expo)** — only if the feature under test is mobile; start it last (`make mobile` or the repo's equivalent) and grab the QR/URL for the handover.

Run long-lived processes **in the background** with output captured to a log file — never in the foreground, where they'd block you from doing anything else:

```bash
make api > /tmp/qa-api.log 2>&1 &   # or the harness's background-run facility
```

Then **verify each service actually came up healthy before starting the next**: curl its health endpoint, or tail its log until you see the "listening on" line. "The command returned" is not "the service is up" — dev servers exit non-zero seconds after starting, or start and immediately crash on a missing env var. A stack of "started" but dead processes wastes exactly the human time this skill exists to save, and the failure surfaces at the worst moment: when the human is mid-QA.

If a service fails to come up, stop and fix it now (see failure handling below) — don't stack more layers on a dead foundation.

## 5. Seed the database surgically

Two rules: **look before you seed**, and **never destroy state you didn't create**.

First inspect what's already there — query the relevant tables for the accounts and records the feature needs. Then seed **only what's missing** to make the feature reachable:

- A test account (or one per role, if the feature involves roles) with a known, simple password.
- The records that put the feature on-screen: products for a checkout flow, an existing post for a comments feature, a pending item for an approval flow. A feature with no data behind it renders as an empty state, and the human ends up QAing your empty state instead of the feature.
- Data in the *right state* — mid-flow features need mid-flow data (an order already in "shipped" for a tracking feature).

Never run a destructive reset (`make db-reset`, re-running a truncating seed script, dropping tables) without asking first. The human's local database may hold state they care about — accounts they use daily, data from a previous QA session they want to compare against. Clobbering it to save yourself an inspection query is a bad trade. If the local db is genuinely broken and a reset is the honest fix, say so and get a yes.

Prefer the repo's seed scripts or API endpoints over raw SQL inserts — they respect password hashing, validations, and relations that hand-written inserts silently violate, producing accounts that exist but can't log in.

## 6. Walk the path yourself

Before handing over, prove the feature is reachable — because "everything is running" and "the feature works end-to-end" are different claims, and the gap between them is always discovered by the human, mid-QA, at maximum annoyance.

Minimum bar:

- **Log in as the test account** via the real auth endpoint (curl the login route, confirm a token/session comes back). Seeded-but-unloggable accounts are the classic silent failure.
- **Hit the feature's route/endpoint** and confirm it returns real content, not a 404, a 500, or a redirect to login.
- **Exercise the feature's first meaningful action** through the API if practical — add the item to the cart, post the comment. You're not doing the QA for the human (their eyes on the UI is the whole point); you're proving the path isn't blocked before they start walking it.

Anything broken here, fix now. This step is the difference between handing over a working demo and handing over homework.

## 7. Hand over a QA brief

End with a compact, copy-paste-ready brief. This is the product of the entire skill — make it self-sufficient:

```
## Ready to QA: <feature>

**Web**     http://localhost:3000
**API**     http://localhost:4000
**Mobile**  exp://... — scan the QR in /tmp/qa-expo.log, or press i in that terminal for the iOS simulator

**Test account**
  email:    qa@test.local
  password: test1234

**Path to the feature**
  1. Log in with the account above
  2. Go to /products, add "Test Widget" to cart
  3. Click checkout — this is the flow under test

**Seeded for this session**
  - qa@test.local (customer role)
  - 3 products, one with a discount (to exercise the discount branch)

**Already running before I started** (untouched): postgres on 5432
**Started by me**: api (4000), web (3000)
```

Adapt the shape, keep the substance: URLs, credentials, exact steps to the feature, what data exists, what you started versus reused.

Then **stay available**. If the human hits an error mid-QA, dropping everything to diagnose and fix it fast is part of this skill's job — read the service logs you captured, fix the cause, tell them when to retry. The QA session ends when the human is done testing, not when the servers are up.

## 8. Offer cleanup

When QA wraps, offer to tear down — and stop **only what you started**. The list from step 3 is your manifest: services that were already running belong to the human's ambient environment and are not yours to kill. Also mention what seed data was added, and offer to remove it if they want a clean slate — but don't delete it unprompted; it's often useful for the next QA round.

## Failure handling

When a service won't start, read its actual log output and fix the cause. Never retry blindly — a process that died for a reason will die for the same reason again, and three identical retries just burns three timeouts learning nothing. The log almost always names the problem in the first screen of output.

The two most common local-boot failures, in order:

1. **Missing env vars.** Symptoms: crash on boot naming a config key, `undefined is not...` in config code, connection attempts to `undefined:5432`. Fix: compare `.env` against `.env.example` (or what `ctx/backend.md` documents), fill the gaps. If a value is a real secret you can't know (an API key), ask the user for it — but first check whether the feature under test even exercises that integration; a payments key doesn't block QAing a profile page.
2. **Unrun migrations.** Symptoms: `relation/table does not exist`, `no such column`, schema-mismatch errors on the first query. Fix: run the repo's migration target (`make migrate` or equivalent) and restart the service.

Other frequent culprits: port conflicts (step 3 exists to prevent these — if one slips through, find the squatter with `lsof` and resolve deliberately), a database container that's still booting when the backend first connects (wait for the db's ready log line, then restart the backend), and stale dependencies after a branch switch (`bun install`, then retry).

Fix the cause, verify the service is healthy, then resume the sequence where it stopped. If something is genuinely broken in the code — the feature crashes on boot — that's a finding, not a setup failure: report it clearly, because "this feature can't be QA'd yet, here's the error" is a faster, more honest outcome than a rigged demo.

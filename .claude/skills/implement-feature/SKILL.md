---
name: implement-feature
description: Execute an implementation plan — build the feature on a branch, smallest slice first, keeping the app runnable at every step and the Makefile/ctx in sync. Use when the user says "implement", "build this", "go build it", points at a plans/ file, or approves a plan from the plan-feature skill.
---

# Implement Feature

Execute the plan and get to a shippable slice fast. The measure of progress is a running feature a human can touch, not lines of code written.

## Read before writing code

- **The plan** (usually `plans/<feature-slug>.md`). It carries the slice definition, the cut-list, and the step order — honor all three. The cut-list is a decision already made; re-litigating it mid-build is scope creep with extra steps. If there's no plan and the request is nontrivial, offer to run the **plan-feature** skill first — ten minutes of planning beats an hour of rework.
- **ctx/** — at minimum `stack.md`, `frontend.md`, `backend.md`, so you build the way this repo builds.
- **The code the plan touches.** Read the actual files before editing them; the plan was written at a point in time and the code may have moved.
- **The root `Makefile`** — it's the single entry point for this repo. Use `make dev`, `make test`, `make db`, etc. instead of raw commands: the targets encode setup the raw command would miss, and using them verifies they still work.

## Work on a feature branch

Create a branch (e.g. `feat/<feature-slug>`) before the first change. Broken main is the enemy of ship-fast — it blocks every other change from shipping while you work.

## Build smallest-slice first, stay runnable

Follow the plan's step order: slice first, everything else after. At every step the app should still start and the existing flows should still work — if `make dev` is broken, fixing that outranks writing the next feature line. Long stretches of "it'll compile once I finish part 4" are where days disappear; keep the feedback loop tight by running the thing as you go.

Match **existing code conventions over personal taste**: naming, file layout, error handling, how components/routes/queries are structured here. Consistency is what lets the next agent (or human) move fast; a locally-prettier pattern that breaks repo convention is a net cost. Prefer boring, well-trodden solutions.

When you hit something the plan didn't foresee, take the cheapest path that keeps the slice shippable — hardcode, stub, or narrow scope — and note it. Only escalate to the user when the surprise threatens the slice itself.

## Keep the repo's contracts true

Two contracts every agent in this repo depends on — update them in the same change, not as a follow-up you'll forget:

- **Makefile stays the single entry point.** If the feature introduces a new command, service, migration, or script, add a `make` target for it (and list it in `make help` if the Makefile has one). Nobody should need tribal knowledge to run this repo.
- **ctx/ stays current truth.** If architecture or stack reality changed — new service, new dependency, changed data model, new pattern — update the relevant `ctx/` file (`backend.md`, `stack.md`, etc.) with short declarative statements of what is true now. Stale ctx poisons every future agent that reads it.

## Verify by running it

Typechecking and unit tests passing is not verification — actually run the feature through its `make` targets (`make dev`, then exercise the flow; `make test` for the suite). Walk the happy path the plan promised, end to end, the way a user would. If you can't exercise it yourself, say exactly what's unverified rather than implying it works.

## Finish and hand off

Wrap up with:

1. **What shipped** — the slice, in one or two sentences.
2. **What was cut or deferred** — anything from the plan you didn't do, plus anything new you cut along the way. Silence about cuts is how they become surprises.
3. **Next steps** — suggest the **local-qa** skill so the user can get the whole system running and try it hands-on, then the **raise-pr** skill to ship it.

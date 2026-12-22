---
name: plan-feature
description: Turn a feature idea or brief into an implementation plan optimized for shipping fast — smallest shippable slice, explicit cut-list, file-level steps, written to plans/. Use when the user says "plan", "how should we build", "what would it take to", hands over a feature brief from a converse or brainstorm session, or asks for any nontrivial build that deserves a plan before code is written.
---

# Plan Feature

Produce a plan whose whole purpose is to shorten time-to-shipped. A good plan here is small, concrete, and honest about what it's NOT doing. Don't write feature code during planning — the deliverable is a plan file the **implement-feature** skill can execute without re-deriving your thinking.

## Read before planning

- `ctx/stack.md`, `ctx/frontend.md`, `ctx/backend.md` — the plan must fit the stack and conventions that actually exist, not a generic best practice. Skim `ctx/vision.md` if the feature's scope is fuzzy, so the slice you pick serves the product.
- The **relevant code**: the files, routes, models, and components the feature will touch. A plan written without reading the code is fiction — step names like "update the API" hide all the real work. Read enough to name files.
- The root `Makefile` — know what `make` targets exist so the plan builds on them and you notice when the feature will need a new one.

If the incoming idea is vague (no clear user, no clear success moment), ask one or two sharpening questions before planning. Better yet, suggest a quick pass through the **converse** skill if the idea needs shaping rather than planning.

## Define the smallest shippable slice

This is the heart of the plan — and it is **derived by working backwards from the user's journey, never picked off a feature list**. Start from how the user should experience this: what they see, what they feel, where the magic moment is. The quality, love, and subconscious stimulation the feature builds in the user's mind is the thing being designed; the slice is whatever thinnest path delivers that moment. When scoping with the human, ask "how should the user see this? what should the journey feel like?" — not "which of these options should we build?".

Then ask: **what is the smallest version a user could actually touch this week?** Not a scaffold, not a prototype — a real, deployed slice of the feature, however narrow. One happy path, hardcoded where hardcoding is safe, ugly where ugly is acceptable. The point is to start the ship → feedback → reiterate loop as early as possible; every week of building before feedback is a week of guessing.

Then write the **"not doing yet" cut-list** — and treat it as a feature of the plan, not an afterthought. It is what protects ship-fast during implementation: when scope creep whispers "while we're in here...", the cut-list is the pre-agreed answer. Be specific ("no team permissions; single-user only", "no retry logic; failures surface as an error toast") so implement-feature knows exactly where the line is. Items on the cut-list are deferred deliberately, not forgotten — say what would trigger picking each one up.

## Write the plan

Write to `plans/<feature-slug>.md` (create `plans/` if it doesn't exist). Structure:

1. **Brief** — one paragraph: what, for whom, why now.
2. **Smallest shippable slice** — what ships first, precisely.
3. **Not doing yet** — the cut-list, with reasons.
4. **Steps** — ordered, concrete, file-level: which files change, what goes in them, in what order. Each step should leave the app runnable. Vague steps ("wire up the backend") mean you haven't read enough code — go read it.
5. **Risks & unknowns** — what could blow up the estimate or the design, and the *cheapest* way to de-risk each (a 20-minute spike, a hardcoded stub, a question for the user). De-risk the scariest unknown first, not last.
6. **Repo upkeep** — new `make` targets the feature needs (so the Makefile stays the single entry point) and which `ctx/` files must be updated when the feature lands (new service? update `backend.md`; new dependency or pattern? update `stack.md`).

Keep the plan short enough that implement-feature reads all of it. A 400-line plan is a design doc wearing a disguise; if the feature genuinely needs that, its slice is too big — cut it.

## Hand off

Show the user the slice and the cut-list — those two are where their judgment matters most — and adjust if they push back. Then end handoff-ready: "Plan is at `plans/<feature-slug>.md`. Run **implement-feature** on it when ready."

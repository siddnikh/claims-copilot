---
name: review-pr
description: Review a pull request for correctness, fit with the project's vision in ctx/, and simplicity — delivering ranked findings with a clear merge verdict. Use whenever the user says "review PR #N", "look at this PR", "check this PR", "can you review this", pastes a GitHub PR URL, or asks whether a PR is safe to merge.
---

# Review a PR

Review the PR the way this project actually needs: catch real bugs, check the change fits the project's direction, and otherwise get out of the way so it can ship. A review that delays merging over taste is a net negative.

## 1. Fetch the whole PR

Use the `gh` CLI to get the full picture, not just the diff:

```
gh pr view <number> --comments        # description, discussion so far
gh pr diff <number>                   # the actual change
gh pr checks <number>                 # is CI green?
```

Read the description and existing comments first — they tell you the intent and what's already been raised, so you don't re-litigate settled points.

## 2. Load project context

Read the relevant `ctx/` files (`vision.md`, `stack.md`, and whichever concern files the diff touches — `frontend.md`, `backend.md`, `design.md`) and any related plan in `plans/` if the repo has one. This is what separates a useful review from a generic one: you're checking **fit-with-project**, not code-in-isolation. A technically fine change that contradicts a recorded decision in ctx/ is a real finding.

## 3. Review, in strict priority order

Spend your attention top-down. Something in tier 1 outweighs everything in tier 3.

1. **Correctness.** Real bugs: broken edge cases, data loss, race conditions, security holes, wrong logic. Trace the code paths that scare you.
2. **Fit with the plan and vision.** Does this match what ctx/ and plans/ say the project is doing? Does it quietly expand scope, contradict a stack decision, or build the wrong slice first?
3. **Simplicity.** Could this be meaningfully less code? Flag over-engineering — abstractions with one caller, config for things that never vary, dependencies where twenty lines would do.
4. **Style nitpicks: basically never.** Naming preferences, formatting, "I would have written it differently" — skip them unless they'll cause an actual bug or genuinely mislead the next reader. This project optimizes for shipping; block only on things that matter.

**Verify before you claim.** If something looks like a bug, don't guess from the diff hunk alone — check out the branch or read the surrounding code (`gh pr checkout <number>`, or Read the files at the touched paths) to confirm how it's actually called and whether the edge case is reachable. A confidently wrong review finding costs more trust than it saves time. If the repo's checks would settle a doubt cheaply, run `make check` / `make test` on the branch.

## 4. Deliver the review

Rank findings by severity, most severe first. For each finding give:

- **file:line** — where it is
- **what breaks** — a concrete failure scenario ("if the user submits an empty form, this throws and the record is half-written"), not a vague "this could be a problem"
- **suggested fix** — brief; a direction, not a rewrite

Format roughly like:

```
## Verdict: <good to merge / merge after fixing #1 / needs rework>

## Findings
1. [blocking] src/api/orders.ts:42 — refund amount isn't clamped; a negative
   quantity produces a negative charge. Fix: validate qty > 0 before computing.
2. [minor] src/lib/dates.ts:10 — duplicates the existing formatDate helper;
   could use that instead.

## Notes
Anything worth saying that isn't a finding (nice pattern, follow-up idea).
```

**Always give a verdict.** "Good to merge" is a complete, valuable review result — say it explicitly and confidently when the PR is fine. A review without a verdict isn't finished; it just adds another round-trip while everyone wonders what you meant.

If the user wants the review posted to GitHub, use `gh pr review <number> --comment --body ...` (or `--approve` / `--request-changes` matching your verdict). Otherwise deliver it in the conversation. If the verdict is good and the PR is the user's own, suggest the natural next step — merge, then the `deploy` skill.

---
name: raise-pr
description: Create a pull request for work done on a branch — runs the repo's checks first, writes an honest PR body from the actual diff, and opens the PR with gh. Use whenever the user says "raise a PR", "open a PR", "ship this", "put this up", "get this reviewed", or when a feature/fix is finished on a branch and needs to go up for review or merge. Also use proactively when implementation work wraps up and the natural next step is a PR.
---

# Raise a PR

Ship the current branch as a small, honest, green pull request. The whole point of a PR is to get work merged and shipped fast — everything below exists to avoid the round-trips that slow that down.

## 1. Check the branch situation

Run `git status` and `git branch --show-current` first.

- **On a feature branch with the work committed** — good, carry on.
- **On main/master** — never work directly on main. Create a branch now (`git checkout -b <short-descriptive-name>`) and move the work there. If there are uncommitted changes, they come along automatically; if commits already landed on local main, branch from here and reset local main back to origin.
- **Uncommitted changes** — commit them with a clear message before anything else. A PR describes commits, not a dirty working tree.

## 2. Run the checks BEFORE pushing

A red PR wastes a full round-trip: CI fails, someone notices, you fix, you re-push, review restarts. That is the opposite of shipping fast. Catch it locally instead.

Check the root `Makefile` (`make help` or read it) for what this repo offers and run what exists:

```
make check    # preferred: usually lint + typecheck + test in one
make test
make lint
```

Use the `make` targets rather than raw underlying commands — the Makefile is the repo's single entry point and encodes the right flags.

**If anything fails:** report the failure to the user plainly. If the fix is small and obviously yours (you broke it in this branch), fix it and re-run. If it's pre-existing or non-trivial, flag it and ask how to proceed. Never push a known-red branch and hope CI feels differently.

## 3. Review the diff and check scope

Read the real diff before writing a word of description:

```
git diff main...HEAD
git log main..HEAD --oneline
```

Two things to judge here:

- **Honesty** — the PR body must describe what the diff actually does, not what you intended. If a drive-by fix or refactor snuck in, say so in the body.
- **Scope** — small, focused PRs review faster and merge faster. If the diff has grown two unrelated things (a feature plus an unrelated refactor, two separate features), tell the user and offer to split it into two PRs. Don't silently ship a grab-bag.

Also skim the relevant `ctx/` files if the change touches product behavior, so the "why" in the PR body matches the project's actual vision rather than a guess.

## 4. Push and create the PR

```
git push -u origin <branch>
gh pr create --title "<concise imperative title>" --body "<body>"
```

Structure the body around three questions a reviewer actually has:

```
## What changed
One or two sentences, plus bullets for the notable pieces.

## Why
The user-facing or technical reason. Link the plan/ctx context if there is one.

## How to test locally
Concrete steps using make targets, e.g.:
- `make dev` then visit /settings and toggle X
- `make test` covers the new parser cases
```

If the repo has a `local-qa` skill, mention it in the test section ("or run the local-qa skill to bring the whole system up"). Reference `make` commands, never raw `bun test`/`next dev` incantations — the Makefile is the entry point.

Keep the body short. A reviewer should grok the PR in one screen. End the body with the standard Claude Code attribution footer if your environment specifies one.

## 5. Hand back the URL

Print the PR URL from `gh pr create` output clearly at the end — that link is the deliverable. Suggest the natural next step: the `review-pr` skill for review, or `deploy` once it merges.

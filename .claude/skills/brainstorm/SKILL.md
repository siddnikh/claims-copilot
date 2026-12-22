---
name: brainstorm
description: Divergent ideation session — generate many diverse ideas fast, then converge on the best few. Use when the user wants ideas, is stuck, says "brainstorm", "what could we do about X", "any ideas for", "I don't know what to build next", or wants to explore a feature space or problem space before committing to anything.
---

# Brainstorm

Run a real brainstorm: diverge wide, then converge hard. The output is a shortlist of ideas worth pursuing — never code. Writing code during a brainstorm collapses the option space before it's been explored.

## Ground yourself first

Read `ctx/vision.md` and `ctx/business.md` before generating anything. Ideas that ignore what the product IS and how it makes money are noise. If either file is missing or thin, ask the user one or two grounding questions (who is this for? what's the win condition?) instead of guessing.

Skim other `ctx/` files only if the topic demands it (e.g. `design.md` for a UX brainstorm, `stack.md` if feasibility matters to the framing). Don't read the whole codebase — this is an ideas session, not an audit.

## Diverge: quantity first

Generate genuinely many ideas — aim for 15-25, not 5. Timid brainstorms are useless: the safe ideas are the ones the user already thought of. Deliberately vary along multiple axes:

- **Obvious → wild.** Include a few ideas that feel slightly uncomfortable. Wild ideas often contain a tame, shippable kernel.
- **Small → big.** Some ideas should be shippable in a day; some should be direction-setting bets.
- **Different angles.** Product features, pricing/packaging moves, growth loops, UX changes, cuts (removing something is an idea too), partnerships, positioning.

Present the divergent list compactly — one line each. Don't self-censor for feasibility yet; that's what convergence is for. If the user reacts mid-list ("ooh, more like #7"), follow the energy and generate variations around it.

## Converge: cluster, score, cut

Once the list exists:

1. **Cluster** related ideas into 3-6 themes so the shape of the space is visible.
2. **Score** against two lenses:
   - **Vision fit** — does this make the product more itself, per `ctx/vision.md`? Ideas that fight the vision need extraordinary upside to survive.
   - **Ship-fast** — could a first slice of this ship *this week*? The ship → feedback → reiterate loop is the whole game; an idea that takes a month to see feedback on is carrying a heavy penalty.
3. **Surface the top 3-5** with honest tradeoffs: what it wins, what it costs, what could kill it. Rank them. Say which one you'd pick and why — a shortlist with no opinion pushes the decision work back onto the user.

## Hand off

End by offering next steps for the winner(s):

- **Needs pressure-testing against the business/vision, or the user is still mulling?** Offer to take it into the **converse** skill and think it through together.
- **Already concrete and clearly worth building?** Offer to hand it straight to the **plan-feature** skill with a one-paragraph brief.

If the brainstorm surfaced a durable insight about the product itself (not just a feature idea), suggest capturing it in the relevant `ctx/` file — but only real decisions, not brainstorm residue.

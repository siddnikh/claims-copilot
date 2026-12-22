---
name: frontend-skill
description: UI building guidance for this repo — pages, components, screens, styling, layout, and mobile UI. Use whenever building or changing ANY user-facing surface — a new page, a component, a screen, a landing page, a form, a dashboard, restyling, layout tweaks, "make it look good", "polish this", "add a button/modal/list" — even if the word "frontend" is never said. If code the user will look at is about to be written, use this first.
---

# Frontend

Build UI that looks like it belongs to *this* product, ships fast, and doesn't skip the cheap-now-expensive-later basics.

## Read the design language before writing UI code

Before any UI work, read `ctx/design.md` (visual direction, tone, UX principles) and `ctx/frontend.md` (stack, project structure, conventions). The design language of this product lives in those files — not in your training-data defaults. Skipping this step is how a repo ends up with three button styles and a page that feels like it came from a different app: each session "just picks something reasonable" and the choices drift apart.

If either file is missing or silent on something you need (no color direction, no spacing scale), that's a signal to ask the user or make a small explicit call — not a license to fall back to generic defaults.

## Follow the repo's patterns over inventing new ones

Before creating a component, look for an existing one that does the job or nearly does. Extending or reusing an existing pattern keeps the UI coherent and is almost always faster than building fresh. When you do build something new, mirror how neighboring components are structured — same file layout, same styling approach, same naming. A codebase where every component follows one convention is one an agent (or human) can move through quickly; that's the DX payoff.

## Ship fast means coherent, not unstyled

The first pass should be working and coherent, not pixel-perfect. Don't burn a session polishing corner radii before the flow even works. But "coherent" has teeth: it means the design direction from `ctx/design.md` is actually applied — the right palette, type, spacing, and tone. Shipping browser-default styling and calling it a fast first pass is not shipping fast; it's deferring the styling work to a second pass that now costs more because the structure wasn't built with the design in mind.

## Cover the basics that are cheap now, expensive later

These take minutes during the build and hours to retrofit:

- **Loading, empty, and error states.** Every view that fetches data has all three, whether you handle them or not — unhandled, they show up as blank screens and console errors during the first real demo. A spinner/skeleton, a one-line empty message, and a readable error are enough.
- **Responsive behavior.** Check the layout at narrow width while building it, not after. Flex/grid choices made with mobile in mind cost nothing extra; retrofitting them means restructuring markup.
- **Semantic HTML and accessible targets.** Real `<button>`, `<a>`, `<label>`, heading hierarchy; touch targets big enough for thumbs. This is free coherence: semantics give keyboard support, focus behavior, and mobile ergonomics without extra code.

## Mobile (Expo / React Native)

When the surface is the Expo app, respect platform conventions rather than porting web idioms: safe areas, native navigation patterns (stack/tab feel), platform-appropriate touch feedback, keyboard avoidance on forms. `ctx/frontend.md` should say how navigation and styling are set up in this repo — follow it. A screen that fights platform conventions feels broken to users even when it works.

## Verify by looking, not compiling

"It compiles" and "it renders correctly" are different claims. After building, run the app — `make dev` for web, `make mobile` for the Expo app (check `make help` if targets differ) — and actually look at what you built: click the flow, resize the window, trigger the empty and error states if you can. Fix what looks wrong before reporting done. A screenshot or a described walkthrough of the real running UI is the deliverable, not a green typecheck.

## Record new design decisions

If a real design decision got made during the build — a new color earned a meaning, a card pattern got established, a spacing rule emerged — append it to `ctx/design.md` in one or two declarative lines. This is how the design language stays consistent across sessions: the next agent reads the decision instead of re-deciding it differently. Only record actual decisions, not restatements of what was already there.

---
name: ux-spec
description: Write a screen or flow spec (tracking/approvals/UX-NNN.md) before a screen is built - user flow, every screen state, copy, accessibility and responsive rules, out of scope. Use when a story has user-facing screens and no UX-NNN yet, or when a spec must change.
---
# UX spec (UX-NNN)

One file per screen or flow: `tracking/approvals/UX-NNN.md`, ≤80 lines. Developers build from it and the
`ux-review` skill checks the built screen against it, so every line must be checkable by using the screen.

## Read first (only these)
- The story section it serves (`tracking/epics/E-NN.md`, `### S-NN.M`) and its acceptance criteria.
- `state/BRIEF.md` (loaded already) and earlier UX files only by id when this flow reuses them (`team find UX-0`).
- The product's text and theme sources if they exist (the stack's i18n file, theme tokens). Never invent a second one.

## Write, in this order
```
# UX-NNN <flow name>   Story: S-NN.M   Status: draft | approved
## Goal
<one sentence: what the user gets done>
## Flow
1. <screen> → <action> → <next screen>   (happy path; then each branch: cancel, error, back)
## Screens
### <screen name>
- Purpose: <one line>
- Layout: <regions top to bottom at 360 px; what changes at ≥1024 px>
- States: empty · loading · error · success · <partial / offline if relevant>  (each: what shows, what the user can do)
- Copy: <key> = "<text>"   (every user-facing string, with its i18n key)
- Interactions: <control> → <result>; keyboard: Tab order, Enter/Esc behaviour
## Accessibility (each must pass in ux-review)
- Targets ≥44×44 px · text contrast ≥4.5:1 (≥3:1 large) · visible focus · labels on every input
- Works by keyboard only · errors named in text, not colour only · light and dark themes · 360 px without side scroll
## Out of scope
- <what this spec does not cover>
```

## Rules
- Visual direction comes from the `frontend-design` skill if installed; colour/font sets: choose a small palette and type pair by hand. Pick once per
  project (record it in a UX-NNN "Theme" spec), then reuse; never restyle per screen.
- Brand purchases, licensed fonts or assets → owner decision through the coordinator.
- No product code. If a spec needs a new contract or data field, say so under a `Needs` line for the tech lead.
- Report ≤5 lines: UX id, screens, open questions.

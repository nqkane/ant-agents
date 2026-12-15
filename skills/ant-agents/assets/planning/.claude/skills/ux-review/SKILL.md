---
name: ux-review
description: Review a built screen against its UX-NNN spec by using the running app - flow, states, copy, accessibility, 360 px and dark mode - and write a ux note with blocking vs minor findings. Use when a task with user-facing changes is in review or merged and has a UX-NNN spec.
---
# UX review of a built screen

Check what a user meets, against the spec, by using the screen. You do not fix code.

## Setup
- `node tools/team.mjs task show T-NNN` → the UX-NNN it cites; read that spec only.
- Claim a copy (`team pool claim --holder ux --task T-NNN`), check out the task's branch (or `origin/main` if merged),
  start the app with the project's run command. Heavy runs only via `team slot`.
- Drive the browser with the Playwright plugin tools (`browser_navigate`, `browser_snapshot`, `browser_click`,
  `browser_resize`, `browser_take_screenshot`). The `webapp-testing` skill's Python scripts need an installed
  Python Playwright: use them only if the project already has it (installs need a security clearance).

## Check, in this order (stop the list at the first blocker and report)
1. **Flow:** walk the happy path and every branch in the spec's Flow; each step lands where the spec says.
2. **States:** make each state appear (empty data, slow or failed request, success). Missing state = blocking.
3. **Copy:** every string matches the spec key; none hard-coded outside the text source.
4. **Accessibility:** keyboard only (Tab order, Enter, Esc, visible focus); labels on inputs (snapshot shows names);
   targets ≥44 px; contrast ≥4.5:1 on text; errors in words, not colour only.
5. **Layout:** `browser_resize` to 360×800 (no side scroll, nothing cut off) and 1280×800; dark mode
   (`browser_emulate_media` colorScheme dark).
6. **Console:** `browser_console_messages`: errors are findings.

## Write the note
`node tools/team.mjs note T-NNN --by ux --kind ux` with first line `UX: pass` or `UX: changes needed`, then
≤10 lines: checked (1-6), findings as `blocking:` / `minor:` with screen, step to reproduce, expected vs actual.
Screenshots go to the task's log folder in the copy, never into tracking/. Minor findings across tasks batch into
one row per area (rules §7). Release the copy (`team pool release <copy> --holder <you>`). Report ≤5 lines.

# Cheat sheet: roles, statuses, who writes what

## Who writes what (single writer rule)
- Each agent: its own task note only (`team note T-NNN --by <name> --kind <k>`).
- Product owner also: `tracking/product-questions.md`, `tracking/epics/E-NN.md`. Tech lead also: `tracking/approvals/D-NNN.md`, `tracking/reviews/R-<date>.md`.
  Security gate: `tracking/clearances/SEC-NNN.md`. UX: `tracking/approvals/UX-NNN.md`. Anyone: `tracking/escalations.md`, `tracking/retro-inbox.md`.
- Coordinator: task list (`team task`), `state/STATE.md`, decisions, owner decisions, session log, lessons, integration debt, raw log.
- Tools: `state/store/*` (never read or edited by hand).

## Statuses and who moves them
`to-do` →(coordinator assigns) `in-progress` →(`team handoff` passes) `in-review` →(reviewer note `Result: approved`) `approved` →(`team land` passes) `merged`
→(QA note `PASS`) `qa-passed` →(PO acceptance note) `accepted` → `done`. Back-edges: `changes-requested`, `qa-failed` (bug task), `paused`, `rework`.

## Note kinds
`evidence` (builder, under the HANDOFF block), `review` (first line `Result: approved|changes-requested`), `qa` (first word `PASS|FAIL`, severity blocker|major|minor),
`acceptance` (accepted or refused with what is missing), `checkpoint` (done, exact next step, blockers).

## Spawn prompt (keep it this short; the role file and rules are already the agent's context)
`You are devK. mode: build|review|land. Task T-NNN. Start with: node tools/team.mjs task show T-NNN. Report in ≤5 lines, then stop.`

## Exit codes worth knowing
`handoff` 7 = diff above the row's tier · `land` 6 = conflict (author runs `team merge-main`), 11 = another landing changed a file the task changed,
12 = dependencies not landed, 13 = gate script changed without its self-test.

## Never
Review or land your own task · land with a red check · `git add -A` · fetch packages outside the security gate · write another task's note ·
touch a single-owner area without its lock · run heavy commands outside `team slot` · read `archive/` or `state/store/` directly · discard an agent's work.

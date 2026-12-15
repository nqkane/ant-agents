# Card: map of where things live (moved from rules/shared.md §1, 2026-12-05)

| What | Where | Writer |
|---|---|---|
| North star | `north-star.md` | owner (via coordinator) |
| The project on one page (always loaded) | `state/BRIEF.md` (≤60 lines) | coordinator, at the roll-up |
| Config: team size, slots, models, commands, budgets | `config/team.json` | coordinator |
| Tier rules (data) | `config/tiers.json` | tech lead approves, coordinator edits |
| Product areas, contracts provided/consumed | `config/areas.json` (`team areas`) | tech lead approves, coordinator edits |
| Live state: locks, claims, slots, agents, main/nightly | `state/store/` via `team` only | tools |
| Coordinator narrative: next 5, promises, owner waits | `state/STATE.md` (≤80 lines) | coordinator |
| Task list | `tracking/tasks.jsonl` via `team task` | coordinator + tools |
| Task notes (hand-off, review, QA, checkpoint) | `tracking/notes/T-NNN.md`, append-only | each agent, own task only |
| Decisions · owner decisions · escalations | `tracking/{decisions,owner-decisions,escalations}.md` | coordinator; anyone may add an escalation |
| Product questions · epics/stories | `tracking/product-questions.md`, `tracking/epics/` | product owner |
| Design approvals · security clearances | `tracking/approvals/D-NNN.md`, `tracking/clearances/SEC-NNN.md` | tech lead · security gate |
| Integration debt (fakes) | `tracking/integration-debt.md` | coordinator |
| Retro inbox · lessons | `tracking/retro-inbox.md` (anyone) · `tracking/lessons.md` (coordinator) | |
| Session log | `tracking/session-log.md` | coordinator |
| Experiments, failures, waste register | `research/raw-log.md` | coordinator |
| Old material | `archive/`: **never opened; only `team find <text>`** | `team archive` |

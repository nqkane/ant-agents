---
description: Weekly roll-up - condense what is still in force into the brief, archive the rest, keep start context in budget
---
You are the coordinator. Run weekly or at the sprint retro, whichever comes first (`team doctor` says when it is due).
The goal: agents keep the whole picture while what they read at start stays inside `budgets.startContextKB`.
Never delete: condense into one line with its id, then move the text to `archive/` (`team find` gets it back).

1. Before: `node tools/team.mjs context` and `node tools/team.mjs doctor`; note the KB per role.
2. **Brief** (`state/BRIEF.md`, ≤60 lines): rewrite against the sources, one line each, every line with its id:
   standing decisions still in force (live `tracking/decisions.md` + the old brief; drop lines no longer true),
   architecture lines (the tech lead's latest review, `BRIEF delta` section), epics done / in flight / next,
   risks and open owner decisions. Set `Last roll-up: <date>`.
3. **Lessons:** a lesson that recurred becomes a rule (replace text in `rules/shared.md` or the role file, then remove
   the lesson); a lesson only some tasks need moves to the matching card; one not relevant for 4 weeks moves to
   `archive/lessons.md`.
4. **Rules, role files and cards:** what grew since the last roll-up must earn its place; merge duplicates, replace
   rather than add. Demote, don't delete: a hot line (rules, project rules, role file) that only some tasks need moves
   to a card with a `when` that reaches them (`config/cards.json`); a card line no task needed since the last two
   roll-ups moves to `archive/`. Promote a card line to hot only when tasks it didn't reach broke it. Every 4th roll-up spawn `tech-lead` once: `Memory audit: read team context --role <each> output and
   rules/shared.md; propose ≤3 cuts that remove no gate.`
5. **Research log:** concluded experiments (Decision filled) → one line in `decisions.md`, row to `archive/raw-log.md`.
   Retro inbox emptied into decisions/lessons. Closed integration-debt rows → `archive/integration-debt.md`.
6. `node tools/team.mjs archive` (moves old decisions, session log, done tasks + notes, dated pages, done epics).
7. Check: `team find` three ids from the brief; each must resolve. `team context` again: every role in budget.
8. Append the before/after KB to the X-04 row's Result in `research/raw-log.md`; session-log entry `## <date> roll-up`;
   commit by path: `git commit -m "[coordinator] roll-up <date>"`.

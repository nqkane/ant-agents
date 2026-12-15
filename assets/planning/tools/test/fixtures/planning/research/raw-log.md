# Raw research log (append-only; corrections marked as corrections)

## Experiments
| ID | Change | Hypothesis and mechanism | Primary metric | Guard | Baseline | Stop condition | Result | Decision | Status |
|---|---|---|---|---|---|---|---|---|---|
| X-01 | Small fixed reading per agent run (CLAUDE.md imports shared.md; one role file; lessons; agents never read STATE/task list whole) | less re-sent context per request lowers usage per landing | bytes of fixed reading per developer run | first-pass rejection, escapes | measure on day 0 (CLAUDE.md+shared+developer+lessons) | tier 0/1 escapes > 2/week | | | proposed |
| X-02 | JSONL task rows + per-task notes + live budgets + archive at every pause | live files stay bounded over weeks | bytes of live tracking files per week | archived items still findable via `team task show` | measure on day 0 | | | | proposed |
| X-03 | Disk hygiene: `team doctor` flags pool leftovers and big files, `team clean` at every pause | garbage seen early stays small | project folder size, weekly | clean never removes work (tested) | measure on day 0 | clean removes anything still needed | | | proposed |
| X-04 | Memory layers: BRIEF + start-context budgets + `team find` + daily clean-up + weekly roll-up | start reading stays flat while the project grows; the brief keeps the big picture | KB read at start per role, weekly (`team context`) | review rejections for "departs from a decision"; misses where `team find` did not resolve an id | measure on day 0 (`team context`) | any role over budget two roll-ups running; context-loss rejections > 1/week | | | proposed |

## Failures and corrected mistakes
| Date | What went wrong | Root cause | Correction |
|---|---|---|---|

## Waste register
| ID | Waste | Measure so far | Cause | Fix | Status |
|---|---|---|---|---|---|

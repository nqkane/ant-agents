# Decisions log (plan or rule changes with reasons; newest last; old entries archived)

## {{DATE}} Bootstrap (from the team template)
- Adopted the agent-team playbook defaults (`rules/shared.md`).
- Two repos side by side: `planning/` (this local-only repo; Claude Code is opened here) and `product/product.git`,
  worked on only in claimed clones under `product/pool/`. No product files in planning, no planning files in product.
- Tracking as JSONL rows + per-task notes instead of a markdown backlog (a previous project's backlog grew past
  200 KB in under two weeks). Live-file budgets enforced by `team doctor`, `team archive` at every pause.
- One developer role file, parameterised by name (no duplicated role files per developer).
- Shared state behind tools/lib/store.mjs: leases, fencing tokens, a contract test suite, so a service can replace it
  before a second machine (rules §9).
- Memory in three layers (always loaded and capped per role · by id · archive via `team find`), daily clean-up at
  `/team-pause`, weekly `/team-rollup` into `state/BRIEF.md` (X-04).
- Flow: the tool moves the status on evidence (hand-off, the reviewer's verdict, landing, QA, acceptance); `team next`
  gives the start order; design approval per story for tier 0/1, per task for tier 2; tokens logged per agent run
  (`team cost`); edits pre-approved only inside the product pool.
- Plugins and skills rank below the team rules; role files name their skills; UX skills `ux-spec`/`ux-review` ship in
  `.claude/skills/`.
- Areas: deployables + contracts/integration/platform in `config/areas.json`; one area per task, enforced at hand-off
  and landing; cross-area work splits into contract → area tasks + an integration (E2E) task.
- Disk hygiene: `team doctor` flags pool leftovers and big files, `team clean` removes leftovers (never work).

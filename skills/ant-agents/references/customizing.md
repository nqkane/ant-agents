# Customizing a ant-agents project (recipes)

All paths are relative to `<project>/planning`. Every rule change is a `tracking/decisions.md` entry (coordinator writes it);
owner rules (`rules/shared.md` §3) change only with the owner.

## Change team size
1. `config/team.json`: `developers`, `heavySlots`, and `pool.copies` (list `wc-1..wc-K`, K ≥ 2 × developers is comfortable).
2. `models.developer` is per **tier** (`0`,`1`,`2`), not per developer.
3. After a **cut**, rewire every open task naming a retired agent (`team tasks`, `team task set T-N owner=dev1`) before starting runs;
   `team next` may still suggest retired names.
4. Raise `heavySlots` only when slot waits exceed 10 minutes on a quiet machine; lower it on load failures.

## Choose or change the stack (OD-002)
- At init: `--stack node|python|go|rust|generic`. Later, by hand: put the commands in `config/team.json` → `commands`
  (`handoff`, `gate`, `nightly`; `{dir}` is the area's check dir), put each area's steps in `<area dir>/check.sh`
  (in the product repo), add allow-list entries to `.claude/settings.json` (background agents cannot answer prompts),
  and add manifest/lockfile patterns to `config/tiers.json` as tier 2 with `"area": "deps"`.
- A new preset: add an entry to `tools/lib/stacks.mjs` (`allow`, `tiers`, `ignore`, `areaCheck`, `config`) and a test line in
  `tools/test/init.test.mjs`.

## Tier rules for your product
`config/tiers.json`: first define what is **money, auth, access, limits, schema, user data** in your paths and mark them tier 2
(`"critical": true` makes the reviewer run a mutation; `"userFacing": true` puts it in QA's user-side batch; `"area": "<lock name>"` makes it a
single-owner area). Unknown path = tier 2; tiers are raise-only. Keep the pattern list short and test with `team tier`.

## Areas and contracts
- New deployable: `team area add <name> --kind app|service|lib` (scaffolds `AREA.md`, `check.sh`, and a task).
- A contract: `contracts/<name>/v<N>/` in the product; the tech lead names provider and consumers in the design; the coordinator
  records them in `config/areas.json` (`provides`, `consumes`). Breaking change = a new version; the old one stays until
  `team areas --contract <name>` shows no consumer.
- Throttle: `maxParallel` (agents at once, default 2), `maxHandoffQueue` (tasks between hand-off and landing, ≤3, deployables only).
- A different model for one area's tier 0/1 tasks: `"model": "sonnet"` on the area.

## Add a role
1. `.claude/agents/<role>.md`: frontmatter (`name`, `description`, `model`) and a body with role-specific steps only, a report limit, and a
   "never" line. Shared rules are already loaded; do not repeat them.
2. `tools/lib/roles.mjs`: add the name to `ROLES` (init asks its model; doctor treats a folder named after it as a role folder).
3. `config/team.json` → `models.<role>`.
4. Read-only role (no working copy)? Add it to `pool.readOnlyRoles` in `config/team.json` (default: tech-lead, product-owner, ux, security-gate).
5. `.claude/agents/coordinator.md`: one line saying when to start it. `team agent start <name> --role <role> --task T-NNN`.

## Drop a role
Never start it, and record an owner decision (e.g. "no UX role: CLI only", "no security gate: no dependencies yet"). Do not delete the
file: the coordinator's loop references them. The security gate can be waived in writing: an owner decision plus
`tracking/clearances/SEC-000.md` containing the line `Verdict: CLEAR`.

## Project rules, rule cards
- `rules/project.md` is hot (every agent, every run): ≤25 lines of rules true only for this project.
- Anything only some tasks need goes into a card: `rules/cards/<name>.md`, registered in `config/cards.json` with `why` and `when`
  (`areas`, `minTier`, `title` regex, `roles`; any match applies). Cards ≤ `maxLines` (60). `team task show` names the cards a task needs.
- At each roll-up, hot lines nobody needed move to a card, card lines nobody needed move to `archive/`.

## Commit identity and a hosted mirror
- `config/team.json` → `commitIdentity` {name, email}: product commits carry it; the `[devK]` prefix still names the agent.
- `mirror.remote`: `product.git` pushes `main` there after each landing (backup only; a failed push is logged, never blocks a landing).
  Switching the *central* remote to a hosted repo with branch protection (only the lander may push main) is OD-003 and needs the owner's account.

## Budgets (what keeps week 6 as cheap as day 1)
`config/team.json` → `budgets`: `stateLines` (80), `briefLines` (60), `noteLines` (250), `tasksLive` (120), `startContextKB` (default 20, coordinator 30),
`rollupEveryDays` (7), `bigFileMB`, `diskWarnPct`/`diskStopPct`. `team doctor` reports, `team archive` enforces. Raise a budget only with a decision that says why.

## Improve the tooling
Edit under `tools/` only through a task: the builder produces `tracking/patches/T-NNN.patch`, a reviewer writes `Result: approved`,
the coordinator runs `team patch apply T-NNN --by coordinator` (runs `node --test` under the landing lock; red = reverted). Keep the
suite green: `node --test` in `planning/`. Tests are hermetic: areas and tiers come from `tools/test/fixtures/config`, tracking from
`tools/test/fixtures/planning`; a test never reads live tracking.

## Upgrade a project to a newer skill version
There is no automatic upgrade (projects carry customizations). Diff `assets/planning/{tools,rules/shared.md,.claude}` against the
project's, take the tool changes as one improvement task (patch flow above), keep the project's `rules/project.md`, `config/*` and tracking.

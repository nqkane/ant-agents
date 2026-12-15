# Shared rules (every agent, every run)

Source: the agent-team playbook (background only; everything needed to work is here). Changing a rule here = a `tracking/decisions.md` entry;
changing an owner rule (§3) needs the owner. The tool is `node tools/team.mjs` (below: `team`).

## 1. Map (full table: card `rules/cards/map.md`)
Ask the tool (`team`), not the files. Your writes: your own task note (`team note`); product owner `tracking/product-questions.md`
and `tracking/epics/`; tech lead `tracking/approvals/D-NNN.md`; anyone `tracking/escalations.md` and `tracking/retro-inbox.md`.
Everything else in planning (task list, STATE, decisions, lessons, config) is the coordinator's. `archive/`: only `team find`.

## 2. Context discipline (this is what keeps week 6 as cheap as day 1)
- **Ask the tool, do not read the files.** `team status`, `team task show T-NNN`, `team tasks --status X`. Never read
  `tasks.jsonl`, `state/store/*`, logs, or `archive/` whole.
- **Read only your task.** A developer reads its task row, its notes, the story section it cites, and the code it touches.
- **Fresh, short sessions.** Every build/review starts from the written note. Stop as soon as you have reported.
- **Evidence goes to the note file; the report stays short.** Final report ≤5 lines, review ≤10, hand-off ≤12.
- **One report, then stop.** Run the final check in the foreground. No background work in the last step.
- **One fact, one file.** Do not restate the state in other files; link (`see T-012`, `see D-004`).
- **Four layers of memory.** Hot, always loaded (never re-read them): rules, your role file, lessons, `state/BRIEF.md`;
  capped per role (`budgets.startContextKB`, `team context`), so a rule change replaces text instead of adding it.
  Warm: rule cards (`rules/cards/`, `config/cards.json`), read only when `team task show` names one for your task or
  `team context --role <you>` lists it for your role. By id: `team task show`, the cited story section, `D-NNN`.
  Cold: `team find <text>` (capped lines), never files. A line belongs in the coldest layer that still reaches
  every task that needs it.
- **Clean-up cadence.** Daily at `/team-pause`: mechanical (archive, clean, budgets; brief lines edited only for what
  changed today). Weekly or at the retro: `/team-rollup` condenses what is still in force into one line with its id
  in the brief, then archives. Nothing is deleted. All budgets live in `config/team.json`; `team doctor` enforces them.
- **Disk hygiene.** Nothing outside your claimed pool copy (never merge into another copy) and
  `<scratchpad>/<your name>/` (never the scratch root), no extra clones; big test files exist once, never per batch.
  `team doctor` flags pool leftovers and files over `budgets.bigFileMB`; `team clean` removes leftovers.
- **Plugins and skills are aids; these rules win.** No worktrees or extra clones, no agents started except by the
  coordinator, main only via `team land`, no brainstorming rounds inside a task run. Use the skills your role file
  names; others only when the task needs them.

## 3. Owner decisions and human gates (never move)
- The owner decides scope, features, prices, dates, release, gates, **any spending**. Only via the coordinator, as an
  entry in `tracking/owner-decisions.md`.
- **No agent pays, signs up, emails, posts, files or spends.** No production release without a QA release report free of
  blocker/major defects **and** the owner's explicit go.
- A saving never removes a gate or a quality measure.

## 4. Who decides
Product behaviour inside scope: product owner (`product-questions.md`). Design/architecture: tech lead (approval
before build). Free technical choices: developer (task note; tech lead may overrule). Process: coordinator. Author vs
reviewer disagree twice: a third developer. Anything from the internet: security gate, except tools the owner
installs personally or tells the coordinator to install (trusted, no clearance). The owner may waive the gate in writing (an owner decision plus `tracking/clearances/SEC-000.md` holding `Verdict: CLEAR`). Agents never extend this themselves.

**Challenge and escalate.** If a rule, design, instruction or finding looks wrong, add an entry to
`tracking/escalations.md` (what, why, evidence, proposal, cost of being wrong), tell the coordinator, keep working on
everything else. If following it could harm security, money, data or users, stop that part and wait.

## 5. Work flow
Statuses: `to-do → in-progress → in-review → approved → merged → qa-passed → accepted → done`;
also `changes-requested` (back to in-progress), `qa-failed` (bug tasks), `paused`, `rework`.
- Task ≈ half a day of agent work, criteria a person could check, an **author and a different reviewer** set before work
  starts. Nobody reviews, approves or lands their own task (the tool refuses).
- **Light path** (config, copy, docs, lint/test fix, style; no deps, nothing external, nothing touching money/auth/
  limits/access/schema/user data): build+tests → one review+land → QA next batch → acceptance.
- **Full path** (everything else): tech-lead design approval `D-NNN` (one per story covers its tier 0/1 tasks; every
  tier 2 task needs its own) → security clearance (anything taken from outside: `tracking/clearances/SEC-NNN.md`) →
  build → review → QA → acceptance. Any reviewer may move light → full.
- **Tiers by files touched** (`team tier`): 0 docs/tests · 1 ordinary features · 2 money, auth, access, limits, schema,
  contracts, CI, the gate, deps, infra. **Unknown path = tier 2. Raise only.**
  Tier 2: the strongest configured model builds and reviews (`models.developer.2`); reviewer runs probes and at least one mutation.
- Fakes allowed, debt recorded: blocked real service → fake behind an adapter + a row in `integration-debt.md`.
- **Areas.** The product is standalone deployables (apps, services, libs) plus three shared areas: `contracts`,
  `integration` (E2E), `platform`. Every product task has exactly one area; hand-off and landing refuse changes
  outside it and run only that area's checks plus the contract tests. Areas meet only through versioned contracts.
  Builders test their own area and their side of each contract; E2E belongs to integration (QA), never to builders.

## 6. Coordination mechanics
- **Claims before work.** Only the coordinator assigns; the row says `in-progress` with you as owner before you start.
- **Own working copy:** `team pool claim --holder <you> --task T-NNN` → your clone + `TEST_DB_SLOT`. Branch `T-NNN-<slug>`.
  Commit **by path** (`git add <paths>`), never `-A`/`.`/`-a`. Title: `[<you>] T-NNN: <what>` (hook enforces).
  Merge main only with `team merge-main T-NNN --wc <copy> --by <you>`; raw `git merge`/`git pull` in the pool is blocked (D-101).
  Push your branch at every checkpoint: code travels only through the remote.
- **Hand-off:** `team handoff T-NNN --wc <copy> --by <you>` (same checks as the landing gate, pushes, writes the block).
- **Landing:** only `team land T-NNN --wc <copy> --by <reviewer>`: lock → merge latest main → gate on the merged head →
  push. main refuses any other push (fencing token). Conflict = author merges main + new hand-off.
- **Heavy runs** (gate, DB suite, browser tests) only via the tool or `team slot <label> --holder <you> -- <cmd>`:
  at most `heavySlots` at once (`config/team.json`), landing first, 60-min timeout.
- **Lock order:** claim > area > landing > slot > testdb. Never wait for a lock above one you hold.
- **Single-owner areas** (`team lock acquire area:<name>`): migrations, contracts, ui-kit, usage/payment gateway, ci, deps.
- **One dependency change at a time**, landed before other waiting work. Package commands carry
  `# cleared:SEC-NNN` (the clearance file says `Verdict: CLEAR`) or the hook blocks them. No `npx`/`dlx`/`bunx`/`uvx`/`curl | sh`.
- **Single writer:** agents write only their own task note (`team note`); the coordinator writes the task list, STATE.md,
  decisions and session log; tools write the store.

## 7. Quality
- **Evidence-based review:** the REVIEW note lists what you ran, probes and mutations tried, what you could not test.
  First line `Result: approved` or `Result: changes-requested`. Anything protecting money/data/access: ≥1 mutation.
- Aim review at what the builder's evidence does **not** cover. A second round reads only the fix diff.
- A hole in a rule on one input path → probe every path to that step before fixing. After fixing a money/access hole,
  attack what the fix trusts (especially client claims).
- Small reviewer fixes (<20 lines, not tier 2): the reviewer commits them and approves, the author confirms in the note; or
  requests changes with no reviewer commit. Never both.
- Minor findings (not users/security/money/data) → one batch row per area, not their own task.
- Flakes: one logged retry, known signature only (the tool does it), ≤2/day. Never retry a real failure.
- Nightly full run on a fresh clone; **red stops all landings** until the cause is traced (`team nightly clear`).

## 8. Improvement work
At most one developer slot on tooling/process/scripts/audits; ≤20% of landings. Every improvement task names its metric
and the value that counts as done. Every process change is an experiment row in `research/raw-log.md` written before.
Planning-tool changes travel as patches in `tracking/patches/`; the coordinator applies them only after `Result: approved`.

## 9. Growing past one machine
Do not build ahead; scale triggers and preconditions: card `rules/cards/scaling.md` (coordinator).

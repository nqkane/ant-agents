<p align="center"><img src="logo/ant-agents.svg" alt="ant-agents logo" width="140"></p>

<h1 align="center">ant-agents</h1>

<p align="center"><b>A small colony of AI agents that builds software together, while you stay in charge.</b><br>
<i>One owner · one coordinator · many developers · one door to <code>main</code></i></p>

> **In plain words:** you describe the product. A coordinator agent hires the rest of the team for you: developers that
> build in parallel, other developers that review, QA that tests like a user, a product owner, a tech lead. Rules are enforced by a
> tool, so agents can't overwrite each other, approve their own work or ship without you. You approve scope, money and releases.
> Everything else keeps moving.


**A Claude Code skill that forms a small software team out of AI agents, and a tool that keeps them honest.**

You talk to one agent, the **coordinator**. It runs a **product owner**, a **tech lead**, several **developers**, **QA**,
a **UX** designer and a **security gate**, each a short role file with its own model, all working on the same product at
the same time without stepping on each other. Anything that matters (who may approve, who may land, what counts as a
valid review, what may touch `main`) is enforced by a zero-dependency CLI, not by asking the agents to be careful.

```mermaid
flowchart LR
  O([You: the owner]) <--> C[Coordinator<br/>your only contact]
  C --> PO[Product owner<br/>epics, stories, acceptance]
  C --> TL[Tech lead<br/>designs, tiers, reviews]
  C --> D1[dev1]
  C --> D2[dev2]
  C --> DN[devN]
  C --> QA[QA<br/>batches, E2E, release check]
  C --> UX[UX]
  C --> SG[Security gate]
  D1 & D2 & DN --> L{{Landing lane<br/>team land}}
  L --> M[(product.git main)]
```

It is built for **one owner who may not read code**, and for **3 to 5 developer agents on one machine**. It is
deliberately small (an ant colony: tiny agents, one shared trail): plain files, git, Node, no server, no database, no framework to install.

- [Why this exists](#why-this-exists) · [Quick start](#quick-start) · [Forming your team](#forming-your-team)
- [How work flows](#how-work-flows) · [Running several developers in parallel](#running-several-developers-in-parallel-with-qa-po-and-tech-lead)
- [A day with the team](#a-day-with-the-team) · [Where humans stay in charge](#where-humans-stay-in-charge)
- [Keeping cost flat](#keeping-cost-flat-as-the-project-grows) · [Customizing](#customizing) · [Scaling](#scaling-beyond-one-machine)
- [Project layout](#project-layout) · [Licence](#licence) · [Contributing](#contributing) · [Contributors](#contributors)
- [Command reference](#command-reference) · [Lessons](#lessons-and-anti-patterns) · [Design principles](#design-principles) · [Evidence](#evidence-what-was-measured-and-how-far-to-trust-it)

---

## Why this exists

Getting one agent to write code is easy. Getting five of them to build a product together for months is a coordination
problem, and four failures came up again and again in the project this grew from (principles in [Design principles](#design-principles)):

| Failure | What it looks like | The mechanism here (not a request to "be careful") |
|---|---|---|
| **Collisions** | Two agents in the same files, or pushing at the same moment | Each agent claims its **own working copy** from a pool; commits **by path**; **one door to `main`**: `team land` takes a lock, merges the latest main, runs the gate on the merged result, then pushes. The remote's `pre-receive` hook refuses every other push to main (fencing token). |
| **Silent quality drift** | Reviews pass things the design forbade; tests that cannot fail | An **author and a different reviewer** per task (the tool refuses self-review); evidence-based review notes; **mutation** required on anything guarding money/data/access; a **tier** computed from the files touched. |
| **Agents deciding what is not theirs** | Scope, spending or installs chosen by an agent | **Human gates** the tool and hooks enforce: owner-only decisions as written entries, a **security gate** for anything from the internet, no agent pays, signs up or releases. |
| **Growing context** | Tracking files pass 200 KB in two weeks; every run rereads more | **Three memory layers**, hard size budgets checked by `team doctor`, an archive nobody opens (only `team find`), short fresh sessions, evidence in files and reports in ≤5 lines. |

> **A rule an agent can forget is a hope; a rule the tool enforces is a guarantee.**

### What the evidence does and does not say

The practices come from one real multi-week project and were measured in a practitioner report (summarised under [Evidence](#evidence-what-was-measured-and-how-far-to-trust-it)). Read the numbers as
*encouraging, from one team*, not as proof:

- Capping heavy runs (full gate, DB suites, browser tests) at two slots: **128 heavy runs in about four hours, 15 waited,
  the longest 6.6 minutes, no load-caused gate failure in 14 landings** (the 95% upper bound still allows about 1 in 5).
- Short fresh sessions: the **share of usage in long-open sessions fell from 93% to 56%**; usage per landing fell too,
  but task mix confounds it.
- Evidence-demanding review found **three serious defects before merge**; post-merge QA found none in 12 exercised tasks.
- Trimming always-loaded instructions cut bytes read per developer run by about 20% (arithmetic, not a token count).
- The cost is real: roughly **a fifth of commits** in the first week were tooling, not product.

The playbook tags every practice *Supported*, *Observed* or *Proposed*. Treat each default below as a starting
point and measure it on your own project.

---

## Quick start

**Prerequisites (once per machine):** Node 20+, git 2.28+, `bash` on PATH (on Windows, Git Bash before WSL), and Claude Code.
Init checks the first three. That is all: no npm packages, no database, no server, and no plugins are required.

### 1. Install the skill

```bash
git clone https://github.com/nqkane/ant-agents.git ~/Work/ant-agents      # or keep it where it is
ln -s ~/Work/ant-agents/skills/ant-agents ~/.claude/skills/ant-agents
```

Restart Claude Code. The skill is now available in every project as `ant-agents`.

### 2. Form a team: just ask

In any Claude Code session:

> "Use ant-agents to set up an agent team for `~/Work/acme`."

Claude asks you four things (project folder, **profile**, **stack**, **areas**), then runs:

```bash
node ~/.claude/skills/ant-agents/scripts/new-project.mjs ~/Work/acme \
  --profile standard --stack node --areas web:app,api:service --yes
```

You can run that yourself too. It creates:

```
~/Work/acme/
  planning/     the team: roles, rules, task list, notes, decisions, tools. You open Claude Code HERE.
  product/      product.git (central repo) + pool/wc-N (one clone per working agent). Product code only.
```

and proves the setup before it finishes: copies the template, builds the product skeleton, runs the **gate** on it, installs
the git hooks and the fencing hook, runs the tool's 578 tests and `team doctor`, makes the first commit.

### 3. Open the team and start

```bash
cd ~/Work/acme/planning && claude
```

The main session *is* the coordinator (`.claude/settings.json` sets it). Then:

1. `/team-start`: it asks for your usage reading, recovers unfinished work, starts the loop.
2. Answer the first **owner decisions** (`tracking/owner-decisions.md`): **OD-001 north star** (what is the product,
   who is it for, what is out of scope), **OD-002 stack**. Until the north star is filled, only bootstrap tasks run: agents
   must not invent product scope.
3. The first task, **T-001**, is a toy task that walks one docs change through every status. It proves the team works on
   your machine before any product work starts.
4. The product owner writes epics and stories; the tech lead approves designs; developers start building.
   Ask `/team-progress` any time. End the day with `/team-pause`.

### Check that it runs (optional, two minutes)

```bash
cd ~/Work/acme/planning
node tools/team.mjs doctor          # expect no errors (it may warn about stray files in Claude's scratch folders)
node tools/team.mjs status          # TEAM paused · nightly unknown · Tasks: to-do 1
node tools/team.mjs next            # START T-001 ... (the toy task)
node --test                         # the tool's own 578 tests, about a minute
```

When T-001 has gone through hand-off, review, landing, QA and acceptance, `team status` shows `accepted 1` and
`main` has moved by exactly one landing. A direct `git push` to `main` from a working copy is refused by the remote
(`pre-receive: main moves only via 'node tools/team.mjs land'`).

### Optional plugins

Nothing below is needed to run the team. Roles use these when installed and otherwise do the same steps by hand:

| Plugin | Used by | Without it |
|---|---|---|
| `superpowers` (test-driven-development, systematic-debugging, verification-before-completion) | developers | test first, break the code once, re-run before hand-off, by hand |
| `code-simplifier` | developers, on their own diff | skipped |
| `frontend-design` | developers and UX, on screens | the UX spec alone guides the look |
| `playwright` | QA and UX review: drive a real browser | QA checks through the CLI or HTTP API and lists browser checks as "not tested" |
| `code-review` | pull-request reviews | idle anyway until the product has a hosted remote (OD-003) |

```bash
claude plugin install superpowers@claude-plugins-official      # and likewise for the others
```

The team rules always win over any plugin's own workflow (no worktrees, no agents started except by the coordinator).

---

## The team

One short instruction file per role (`planning/.claude/agents/<role>.md`); the shared rules load once for everyone
(`rules/shared.md`). One developer file serves any number of developers: each is told its name (`dev1`, `dev2`…) when started.

| Role | Does | Never does | Runs |
|---|---|---|---|
| **Coordinator** | Your single contact. Assigns tasks, starts and stops agents, keeps state, runs rituals, brings decisions to you. | Write product code; decide scope, price, dates or spending. | The main session; **ends at least daily** and restarts fresh |
| **Product owner** | Epics and stories with checkable acceptance criteria; answers product questions inside approved scope; **accepts** finished stories by using the product. | Change scope, price or dates. | One acceptance round per day, when stories are ready |
| **Tech lead** | **Approves designs before build** (`D-NNN`), owns the tier rules and the contracts between areas, project review every 3 days. | Write code or review line by line. | Short batched runs |
| **Developer ×N** | Builds one task on a branch with tests; or reviews and lands **another** developer's task. | Review or land its own task; touch `main`; `git add -A`. | One task per run, ≈ half a day of work |
| **QA** | Tests merged work **from the user's side** in daily batches: attack checks, real-adapter checks, E2E tests from acceptance criteria, release check. | Fix product code. | Daily batch, only when something is merged |
| **UX** | Screen specs before build (`ux-spec` skill), copy, review of built screens in a real browser (`ux-review` skill). | Write product code; buy assets. | When a story has screens |
| **Security gate** | Clears **anything taken from the internet** (packages, images, datasets): `CLEAR` / `CLEAR WITH CONDITIONS` / `BLOCKED`. | Download or run what it is clearing. | On request |

**Models follow risk.** The strongest model goes where a wrong call is expensive (tech lead, tier 2 code, security), a
cheaper one to routine work. Defaults are in `config/team.json` → `models`; you choose them at setup.

---

## Forming your team

You decide four things at setup; all of them can change later in `config/team.json` (and `team area add`).

### Profile: how many developers?

| Profile | Developers | Heavy slots | Pool copies | Use when |
|---|---|---|---|---|
| `lean` | 2 | 1 | 4 | Solo owner, small product, modest usage allowance. Two is the minimum: **every task needs an author and a different reviewer.** |
| `standard` | 3 | 2 | 6 | The tested default. Two build while the third reviews or lands. |
| `full` | 5 | 3 | 10 | Several independent areas, a strong machine, a large allowance. Usage, not CPU, is usually the first limit. |

*More agents is not more throughput.* Add developers only while there are **ready tasks in separate areas**; otherwise
they queue on locks. The tool's scale triggers (below) tell you when to stop.

### Stack presets

`--stack node | python | go | rust | generic` adds only what is stack-specific: the permission allow-list in
`.claude/settings.json` (background agents cannot answer prompts), tier-2 lines for manifests and lockfiles (a dependency
change is a single-owner area, one at a time), `.gitignore` lines, and the body of each area's `check.sh`. `rust` also
caps compile jobs per run and never shares build output between clones. Adding a stack is one entry in
`tools/lib/stacks.mjs`. If you pick `generic`, fill `check.sh` when the owner decides OD-002.

### Areas: how parallel work stays apart

The product is split into **standalone areas** (`app`, `service`, `lib`) plus three shared ones: `contracts`
(versioned interfaces between areas, `contracts/<name>/v<N>/`), `integration` (E2E tests, owned by QA) and `platform`
(scripts, CI, docs). Every product task has **exactly one area**; hand-off and landing refuse changes outside it and run only
that area's checks plus the contract tests. Areas meet only through contracts, so `web` and `api` can be built by
`dev1` and `dev2` at the same time. Example: `--areas web:app,api:service,worker:service`.

### Roles on your team

Start with all of them; they cost nothing until they run (**no empty batches**: QA, acceptance and design runs start only
when their queue has work). To drop a role, simply never start it (UX for a CLI product, security gate for a tool with
no dependencies, with a recorded owner decision). To add one, see [Customizing](#customizing).

---

## How work flows

A **task** is about half a day of agent work with acceptance criteria a person could check. Its author and a different
reviewer are set **before** work starts. The status moves along a fixed path, and the tool moves most steps itself from evidence:

```mermaid
stateDiagram-v2
  [*] --> todo: coordinator adds task
  todo --> in_progress: coordinator assigns author + reviewer
  in_progress --> in_review: team handoff passes (tool)
  in_review --> approved: reviewer notes "Result: approved" (tool)
  in_review --> changes_requested: "Result: changes-requested" (tool)
  changes_requested --> in_progress
  approved --> merged: team land passes the gate on the merged head (tool)
  merged --> qa_passed: QA note PASS (tool)
  merged --> qa_failed: QA note FAIL, becomes a bug task (tool)
  qa_passed --> accepted: product owner's acceptance note (tool)
  accepted --> done: archive
```
*(to-do, in-progress, in-review, approved, merged, qa-passed, accepted, done; plus `paused`, `rework`.)*

### Two paths, by risk

- **Light path** — config, copy, docs, lint/test fixes, style; no dependencies, nothing external, nothing touching money,
  auth, limits, access, schema or user data: build + tests → one review that also lands → QA next batch → acceptance.
- **Full path** — everything else: **tech-lead design approval `D-NNN`** → (security clearance if anything external) → build →
  review → QA → acceptance. One design covers all tier 0/1 tasks of a story; **every tier 2 task needs its own**. Any
  reviewer may move a task from light to full, never the other way.

### Tiers come from files, not opinions

`config/tiers.json` maps path patterns to a tier. A task's tier is the highest tier among the files it touches.

| Tier | What | Extra rigor |
|---|---|---|
| 0 | docs, tests | light path |
| 1 | ordinary features | normal review |
| 2 | money, auth, access, limits, schema, **contracts**, CI, the gate, dependencies, infra | own design approval, **strongest model builds and reviews, tests written first by a different agent, reviewer runs probes and at least one mutation** |

**An unknown path is tier 2, and a tier can only be raised.** Add your project's money/auth/schema paths to `tiers.json` at OD-002.

### Evidence-based review

A review note begins `Result: approved` or `Result: changes-requested`, then lists *what you ran, probes and mutations
tried, findings (blocking vs minor), what you could not test* in ≤10 lines. The reviewer aims at what the builder's
evidence does **not** cover; a second round reads only the fix diff. "Break the rule the change protects once; a test must go
red" is how tests that cannot fail get caught.

---

## Running several developers in parallel, with QA, PO and tech lead

This is the core loop. Everything below is enforced by `team`, which the agents call.

```mermaid
sequenceDiagram
  autonumber
  actor Owner
  participant C as Coordinator
  participant PO as Product owner
  participant TL as Tech lead
  participant D1 as dev1 (web)
  participant D2 as dev2 (api)
  participant D3 as dev3
  participant QA
  Owner->>C: /team-start
  C->>PO: stories for the next sprint
  PO-->>C: S-01.1 .. S-01.4 with acceptance criteria
  C->>TL: designs for the stories (batched)
  TL-->>C: D-001 approved (contract orders/v1), D-002 approved
  par tasks in separate areas, each in its own working copy
    C->>D1: T-010 web (design D-001)
    D1->>D1: claim wc-1, branch T-010, build + tests
  and
    C->>D2: T-011 api (design D-001)
    D2->>D2: claim wc-2, branch T-011, build + tests
  and
    C->>QA: T-012 integration: E2E from the contract
  end
  D1->>C: handoff PASS (gate checks ran)
  C->>D3: review T-010 (not the author)
  D3->>D3: probes + mutation, REVIEW note
  D3->>D3: team land T-010 (lock, merge main, gate, push)
  Note over D3: only team land can move main
  D2->>C: handoff PASS
  C->>D1: review T-011, then land
  C->>QA: daily batch: merged tasks, from the user's side
  QA-->>C: T-010 PASS, T-011 PASS (T-0xx FAIL: bug task)
  C->>PO: acceptance round
  PO-->>C: S-01.1 accepted, S-01.2 refused: what is missing
  C-->>Owner: what a user can now do, what waits for you
```

### What keeps parallel agents from colliding

| Mechanism | Detail |
|---|---|
| **Claims before work** | Only the coordinator assigns. The row says `in-progress` with the agent as owner *before* it starts. |
| **Own working copy** | `team pool claim` gives one clone (`wc-N`) and a `TEST_DB_SLOT` for a private test database and ports. Nothing outside it; nothing shared. |
| **Commits by path** | `git add <paths>`, never `-A`. Title `[dev1] T-010: <what>` is enforced by a hook. |
| **One door to main** | `team land`: lock → fetch → land order → no file changed on main since the base → merge latest main → **gate on the merged head** → push. Conflict ⇒ the *author* merges main (`team merge-main`) and hands off again. |
| **Leases, not trust** | Every claim and lock expires on the store's clock; a crashed agent's lock just runs out. Fixed lock order (claim > area > landing > slot > testdb) rules out deadlock. |
| **Bounded heavy runs** | Full gate, DB suites, browser tests go through `team slot`: at most `heavySlots` at once, landing first, 60-minute timeout. |
| **Areas** | Hand-off refuses files outside the task's area; each area has a hand-off queue depth (`maxHandoffQueue`); single-owner areas (`contracts`, `deps`, `ci`, migrations) need a lock. |
| **Never discard work** | An agent that dies is checkpointed by the coordinator: `[coordinator] T-NNN: WIP recovered`, pushed to its branch. The next agent continues from it. |
| **Fakes with debt** | A blocked real service gets a fake behind an adapter **and** a row in `integration-debt.md`. |

### Work that crosses areas

A story touching several areas becomes (1) a **contracts** task with its design (new or changed contract; new version if
breaking), (2) **one task per area**, each depending on the contract task, and (3) one **integration** task for the story's
E2E tests, owned by **QA**, started at once against the contract, while the areas are built. Builders test their own area
and their side of each contract; E2E belongs to QA, never to builders.

### `team next`: the coordinator does not improvise the order

`team next` prints what to start, in priority order: **bugs → resume → reviews → landings → QA / acceptance / design batches
→ ready to-do**, with dependencies, approved designs and area limits already checked. The coordinator refills free developer
slots from the top. Not in the list = not started.

### More than one QA, PO or tech lead?

Agent names are free-form (`team agent start qa-web --role qa …`), so you can run a second QA on a different area, and
claims and slots keep them apart. The default is **one batch per day per role**; add a second only when the QA queue is
the measured bottleneck (`team metrics`). Read-only roles (tech lead, PO, UX, security gate) take no working copy.

---

## A day with the team

| When | You type | What happens |
|---|---|---|
| Morning | `/team-start` | Usage reading, **recover first** (dirty or unpushed copies become WIP commits; expired claims released), then refill developer slots. |
| Any time | `/team-progress` | Report only, features first: what a user can now do, each agent, what waits for you. |
| Any time | `/team-dashboard` | Rebuilds `dashboard.html` from the sources. |
| End of day | `/team-pause` | Every agent checkpoints (WIP + notes), tasks → `paused`, `STATE.md` rewritten, **end-of-session review** (metrics, cost, a tech-lead pass: ≤3 recommendations, never removing a gate), archive, disk clean-up, local commit. |
| Weekly | `/team-rollup` | Condenses what is still in force into the one-page `state/BRIEF.md`, turns recurring lessons into rules, archives the rest, checks every start-context budget. |

**Rituals** (the coordinator runs them): a daily tech-lead design run, QA batch and PO acceptance round, **each only when its
queue has work**; sprint planning and retro when the sprint's work is done (read `retro-inbox.md`; size and design-check
the next epics a sprint ahead); a **tech-lead project review every 3 days** or on a design change; a demo every 2 days.
At most **one developer slot on tooling/process** and ≤20% of landings; every process change is an experiment row in
`research/raw-log.md`, written *before*.

The coordinator's own conversation is the longest context there is, so it **ends daily** and the next day starts fresh from
the written state (`/team-start`). It never resumes an old conversation.

---

## Where humans stay in charge

These lines never move, whatever a saving or an agent's argument suggests:

- **You decide** scope, features, prices, dates, releases and **any spending**, as entries in `tracking/owner-decisions.md`
  with options, a recommendation and the cost of waiting. Nothing else blocks the team on you.
- **No agent pays, signs up, emails, posts or files anything.** No production release without a QA release report free of
  blocker/major defects **and** your explicit go.
- Anything an agent wants from the internet goes through the **security gate**; install commands are blocked unless they
  carry `# cleared:SEC-NNN` for a clearance whose file says `Verdict: CLEAR`. Tools you install yourself are trusted.
- Any agent may **challenge** a rule, design or finding by writing an escalation (what, why, evidence, proposal, cost of
  being wrong). If following it could harm security, money, data or users, that part stops until resolved.
- **A saving never removes a gate or a quality measure.**

Who decides what: product behaviour inside scope → product owner · design and architecture → tech lead (before build) ·
free technical choices → the developer (tech lead may overrule) · process → coordinator · author and reviewer disagree
twice → a third developer.

---

## Keeping cost flat as the project grows

The failure that arrives slowly: decisions, notes and logs pile up, every run reads more of them, and week 6 costs more than
day 1 for the same output. Deleting history would make agents forget *why*. So memory has layers and a rhythm.

| Layer | Holds | How its cost is controlled |
|---|---|---|
| **Hot**, always loaded | `rules/shared.md`, your role file, `rules/project.md`, lessons, the one-page `state/BRIEF.md` (≤60 lines, every line with its source id) | A hard KB budget per role (`team context`, checked by `team doctor`). A rule change must *replace* text. |
| **Warm**, by id or condition | The task row and its last notes, the story section it cites, its design `D-NNN`, **rule cards** (`rules/cards/`, selected per task by `config/cards.json`: area, tier, title regex, role) | `team task show T-NNN` returns only that item; cards load only for tasks they apply to. |
| **Cold** | Everything old: finished tasks, past decisions, logs | Nobody opens archive files; `team find <text>` returns a few capped lines. |

- **Ask the tool, don't read the files.** `team status`, `team task show`, `team tasks --status X`, never `tasks.jsonl`.
- **Short fresh sessions.** Every build or review starts from the written note; the final report is ≤5 lines (review ≤10,
  hand-off ≤12); evidence goes to the task note; one report, then stop.
- **Clean-up cadence.** Daily and *mechanical* at `/team-pause` (archive, clean, budget checks): cheap and safe. Weekly and
  *judgmental* at `/team-rollup` (rewrite the brief, promote lessons, demote unused rules): costly and risky, so rare.
  Every 4th roll-up the tech lead looks for rules that can go without removing any check.
- **Visible cost.** Every run's tokens are recorded (`agent stop --tokens`), so `team cost` reports per landing, role and model.

---

## Customizing

| To change… | Edit | Notes |
|---|---|---|
| Models per role | `config/team.json` → `models` (also the `model:` line in `.claude/agents/*.md`) | developer models are per tier: `models.developer.0/1/2` |
| Team size | `developers`, `heavySlots`, `pool.copies` | after a size cut, rewire any open row naming a retired agent |
| Risk rules | `config/tiers.json` | add money/auth/schema/PII paths; `userFacing` and `critical` flags drive QA and mutation |
| Areas and contracts | `config/areas.json`, `team area add <n> --kind service`, `team areas` | the tech lead sets `provides`/`consumes` with each design |
| Project-only rules | `rules/project.md` (≤25 lines) | commit identity, licence headers, owner-only items |
| Situational rules | `rules/cards/*.md` + `config/cards.json` | read only by tasks they match (`areas`, `minTier`, `title`, `roles`) |
| A role's steps | `.claude/agents/<role>.md` | keep it to role-specific steps; shared rules stay in `rules/shared.md` |
| Budgets | `config/team.json` → `budgets` | enforced by `team doctor` and `team archive` |
| A new stack | `tools/lib/stacks.mjs` | allow-list, tier lines, ignore lines, area check |
| Process rules | `rules/shared.md` | a rule change is a `tracking/decisions.md` entry; owner rules (§3) need the owner |

**Adding a role** (e.g. `devops`, `docs`): create `.claude/agents/<role>.md` (frontmatter `name`, `description`, `model`; body
= role-specific steps and a "never" line), add it to `ROLES` in `tools/lib/roles.mjs` so init asks its model, and tell the
coordinator in `coordinator.md` when to start it. If it must not use a working copy, add it to `pool.readOnlyRoles`.

**Improving the tooling itself** travels as a patch in `tracking/patches/` that the coordinator applies only after a
`Result: approved` review (`team patch apply`): the tests run under the landing lock; red means reverted.
Recipes and examples: [`references/customizing.md`](skills/ant-agents/references/customizing.md).

---

## Scaling beyond one machine

Do not build ahead. The design is already shaped for it: code travels only through the remote, every agent has its own
clone, shared state sits behind one interface (`tools/lib/store.mjs`: leases from the store's clock, fencing tokens checked
by the remote's `pre-receive` hook) with a contract test suite any replacement must pass, and a worker registry
(`config/workers.json`) holds one worker. **Triggers, in order:**

1. Budget won't last the period → cut usage per landing; **do not add agents**.
2. Fewer ready streams than agents → don't add agents.
3. Slot wait >10 minutes or >2 retries a day → a hosted gate, then a second machine.
4. Landing queue longer than the gate takes → a merge queue.
5. Daily idle on a lock → split the areas.
6. An incident outside a project folder → containers.

Before a second machine: move the store behind a service (same semantics, same tests), per-agent short-lived credentials,
only the lander may push `main`, one pinned image. The product remote can be hosted any time (OD-003): `config/team.json` →
`mirror.remote` pushes `main` to a hosted repo after each landing as an off-machine backup.

---

## Command reference

Agents call these; you rarely need to. `node tools/team.mjs help` is the source of truth.

| Command | Purpose |
|---|---|
| `team status` / `doctor` | One-screen state; stale claims and locks, unpushed work, budgets, disk |
| `team next` | What to start now, in priority order |
| `team task add\|set\|show`, `tasks`, `note` | The task list and per-task notes (verdict notes move the status) |
| `team areas`, `area add` | The product map and contracts |
| `team agent start\|stop`, `pool claim\|release\|list` | Agent runs (with token counts) and working copies |
| `team tier`, `handoff`, `merge-main`, `land` | Classify a diff; hand-off check; sync with main; the only way to land |
| `team slot <label> -- <cmd>`, `lock …` | Bounded heavy runs; leases |
| `team nightly run\|show\|clear` | Full run on a fresh clone; red stops all landings |
| `team context`, `archive`, `find`, `clean` | Memory budgets, archive, capped search, leftovers |
| `team metrics`, `cost`, `usage`, `dashboard` | Numbers per session or day, tokens, usage readings, the dashboard page |
| `team patch apply` | Apply an approved planning-tool patch |

Verify the tooling any time: `cd planning && node --test && node tools/team.mjs doctor`.

---

## Lessons and anti-patterns

From the project's retros and the practitioner playbook it grew from:

| Anti-pattern | Why it hurts | Instead |
|---|---|---|
| Long-open agent sessions | Every request re-sends a growing context | Fresh sessions from written notes; stop when reported |
| The same fact in several files | Contradictions mislead fresh agents | One source, generated views, a single writer |
| A check only at the last gate | An extra review round per miss | The hand-off runs the same checks as the landing gate |
| Full re-review of a small fix | Re-derives everything | Second round reads the fix diff only |
| A rule nobody counts | Broken unnoticed | Count it in the daily metrics or drop it |
| Silent retries | Hide real failures | One logged retry, known flake signature only, ≤2 a day |
| Building the distributed system in advance | Cost with no benefit on one machine | Clean interfaces, simple one-machine implementations |
| Commands that fetch unknown packages | Supply-chain risk | Repository scripts only; clearance for new tools |
| Tooling work with no target | Quietly takes a third of capacity | A metric and a target per task; one-slot cap |
| **Saving by removing a gate** | Quality falls unmeasured | A saving never removes a gate or a quality measure |

And one meta-lesson: *a process is only as good as its last end-to-end run.* The first toy task pushed through every step
found three real defects review had missed. The tool's flow is an automated test (`tools/test/flow.test.mjs`); keep it cheap
to repeat.

---

## Project layout

```
ant-agents/
  README.md  LICENSE  CONTRIBUTING.md  THIRD-PARTY-NOTICES
  .github/                      CODEOWNERS, pull-request template
  logo/ant-agents.svg           the logo
  skills/ant-agents/            THE SKILL (symlink or copy this folder into ~/.claude/skills/)
    SKILL.md                    when to use it, how Claude creates / operates / customizes a team
    scripts/new-project.mjs     copies assets/planning into <project>/planning and runs its init
    references/                 agent-readable cheat sheets (customizing, roles and flow)
    assets/planning/            the template planning repo (what every new project starts from)
      CLAUDE.md  rules/         shared rules, project rules, rule cards
      .claude/                  agents (roles), commands (/team-*), skills (ux-spec, ux-review)
      config/                   team.json · tiers.json · areas.json · cards.json · workers.json
      templates/                stubs for tracking/state/research · product skeleton (ADR-0001) · area scaffold
      tools/                    team.mjs (the CLI) · init.mjs · lib/ (incl. stacks.mjs) · hooks/ · test/ (578 tests)
```

Requirements: Node 20+ (tests were run on 22), git 2.28+, bash. No npm packages.

### Provenance

`ant-agents` is the generalised form of an agent-team template, with the lessons of its first long production run
(500+ tasks) folded back in: rule cards and the warm memory layer, tiers-as-data, areas and contracts, hand-off queues,
the merge guard, disk hygiene, cost metrics and the dashboard. Everything specific to that project was removed; the tool
tests use neutral fixture names (`acme`, `geokit`) and stay hermetic.

## Licence

[MIT](LICENSE), Copyright (c) 2026 nqkane. Nothing third-party is bundled; see [`THIRD-PARTY-NOTICES`](THIRD-PARTY-NOTICES).

## Contributing

Fixes, stack presets, roles, rule cards, tests and clearer docs are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) first:
it has the ground rules, how to set up and run the 578 tests, where things live, and the pull-request checklist.

## Contributors

- [@nqkane](https://github.com/nqkane): author and maintainer.

Every pull request needs a review from the owner ([`CODEOWNERS`](.github/CODEOWNERS)). To be listed here, open a pull request.

---

## Design principles

1. **The tool enforces, the text explains.** Who may approve, who may land, what counts as a valid review: checked by code.
2. **Code travels only through the remote.** Every agent has its own copy; work moves by push and pull, never by a shared folder.
3. **Ask the tool, don't read the files.** Agents query state (`team status`, `team task show`) instead of reading whole tracking files.
4. **Humans own the irreversible.** Scope, money, releases and accounts are decided by the owner.
5. **Short, fresh sessions.** Each run starts from a written note, does one job, reports in a few lines and stops.
6. **Measure before believing.** Every process change is an experiment with a baseline, a metric, a guard and a stop condition.
7. **Two repositories, side by side.** `planning/` (team, rules, tracking, tools) and `product/` (central repo + one clone per agent) never mix:
   the product carries no process files, process changes never show in product history, and a product clone running tests cannot
   pick up the team's instructions by accident.

## Cost and pace controls

Developer agents dominate usage; specialists are a small share. Cost follows the number of developers running and how long their
sessions stay open, so most levers act there.

| Control | Default | Tune when | Basis |
|---|---|---|---|
| Parallel developers | 3, on tasks touching different files | Lower when the budget will not last; raise only when ready, independent streams outnumber agents | Observed |
| Model per role and tier | Strongest for tier 2, security and design review; mid for coordinator, PO, QA, UX and tiers 0/1 | Down a level when a role's escapes stay at zero; up after an escape | Proposed |
| Short, fresh sessions | Every build/review starts from the written note; stop an agent as soon as it reported | Watch the share of usage in long-open sessions | Observed |
| Cap on improvement work | One developer slot on tooling/process/audits, ≤20% of landings | A second slot only if it unblocks waiting product work, and tell the owner | Observed (it grew to a third without the cap) |
| No improvement without a target | Every tooling task names its metric and the value that counts as done | | Observed |
| Batched specialist runs | One tech-lead run and one QA batch a day, plus designs that block a developer | Count specialist runs | Observed |
| Foreground final check, one report | Run the last check in the foreground, one report, stop; no background work in the last step | Count duplicate reports | Observed (a background check re-sent the same report many times) |
| Slim shared instructions | One shared rules file; role files hold only role-specific steps | Re-measure fixed reading per run after a few days; the saving is the copies | Observed |
| Feed the gates | Size and gate-check the next epics a sprint ahead; start designs while the current epic is built | If developers wait on a design, assign the design first | Observed |
| Fill idle slots | Refill a free slot at once when ready work exists | Track idle slot minutes | Proposed |
| Continuous flow | A sprint ends when its work is done, not on a date; planning and retro start at once. Dates are targets: if work runs late, the owner moves the date rather than cut quality | | |

## Metrics to track

Write each metric as code **before** the first process change, with **one counting method per metric**: a hand count compared with a
script count once produced a "fall" that did not exist. Tag each task `product` or `improvement` at creation so shares are counted, not guessed.
`team metrics` and `team cost` produce most of these into `research/daily/`.

| Metric | Counting method |
|---|---|
| Landings | Merge commits on main titled `Land T-…`, first-parent, per calendar day |
| Improvement share | Landings tagged `improvement` ÷ all landings |
| Usage per landing | Change between two usage readings ÷ landings between them, by tier |
| Long-open session share | Share of usage in sessions active across many separate hours |
| First-pass rejection | First reviews ending `changes-requested` ÷ first reviews |
| Review rounds · minutes in review | Rounds per landed task · median minutes from in-review to merged |
| Merge-main commits per landing | How often main moves under a review |
| Gate failures not caused by the change | Red gates traced to load, flakes or environment |
| Heavy-run waits | From the slot log: runs that waited, longest and total minutes, timeouts, logged retries |
| Hand-off check time | From the fixed HANDOFF block |
| Serious defects by stage | Data loss, security, money or access defects: found in review, in QA, escaped |
| Quality guards | Escaped defects by tier, skip escapes (scoped checks that hid a defect, >2 a week puts the full check back), red nightlies |

Collect at least a week of baseline automatically, change **one thing at a time** (or alternate periods), record confounders daily (task
mix, agent count, model versions, machine load), write down *before* the change the effect size that counts as success and the guard
measure that must not worsen, report negative and neutral results, and have someone outside the change re-run the numbers.

## Setup checklist for a new project

The skill does most of this for you; this is what "done" means.

- [ ] North star written: what the product is, who it is for, release rule, out of scope, success numbers (OD-001).
- [ ] Owner decisions and human gates named and written into the shared rules (scope, price, dates, release, spending).
- [ ] N developers, model per role, heavy slots chosen (profile defaults are fine).
- [ ] Target operating systems of the tooling decided on day one and each tested, including runtime behaviour.
- [ ] Two repositories: product (private remote) and local-only planning; planning files never copied into the product.
- [ ] Shared rules file plus one role file per role, each pointing to the shared file rather than copying it.
- [ ] Tracking files, control commands, a metrics script, an end-of-session template, a raw log.
- [ ] Landing command (lock, merge latest main, gate on the merged head, push) and a hand-off check running the same checks.
- [ ] A working copy per agent, a test-database slot pool, machine slots, a written lock order.
- [ ] Tier rules as data; unknown paths default to the highest tier.
- [ ] A nightly full run on a clean machine; red stops landings.
- [ ] Hooks: commit titles name the author; commands that fetch unknown packages are blocked; only the landing command pushes main.
- [ ] Every check step and test file timed once.
- [ ] One onboarding run per developer role, then **one toy task end to end through every status**.
- [ ] A baseline of a few days before changing any process.

**If you adopt nothing else, adopt these, in order:** a state file and per-task notes · one author and a different reviewer per task, claims before
work · one landing command that tests the merged result · a cap on heavy runs on a shared machine · time the checks once · reviews that
must show evidence, with a mutation on anything guarding money, data or access · a nightly full run that stops the line when red · the raw log
and one counting method per metric.

## Evidence: what was measured, and how far to trust it

The numbers come from an observational practitioner report on one team (3 to 4 developer agents plus specialists, one machine, a capped
usage allowance) over about one week, most measures taken on two or three working days, with every figure re-checked against version-control
history, the slot log, usage readings and task notes. Questions it asked, and what it found:

| Question / intervention | Before | After | Reading |
|---|---|---|---|
| Gate failures not caused by the change (cap heavy runs at 2) | Two incidents in ~2 days: 13 of 634 browser tests failed under three parallel workers; a landing failed 43 of 3,310 tests when processes could not start | 0 load-caused failures in 14 landings (95% upper bound ≈19%) | Improved, weakly: zero in 14 cannot exclude 1 in 5 |
| Waiting for a slot | n/a | 128 heavy runs in ~4 h: 15 waited (12%), longest 6.6 min, total 23.6 min, none timed out; gate held a slot a median 4.7 min | Below the 10-minute stop condition |
| Share of usage in long-open sessions (short fresh sessions) | 93% | 56% | Improved on the tool's own flag; two readings |
| Usage points per landing | 0.89 (25 points, 28 landings) | 0.53 (10 points, 19 landings) | Lower, **not shown to be a gain**: task mix, time periods and several simultaneous changes confound it |
| Where test time goes (measurement, not a change) | Assumed: the application's tests dominate | Measured: process-spawning tool tests 66% of test time | The assumption was wrong; **time before optimising** |
| Scoped check | Median 159 s | Median 220 s (unverified); direct pair 200 → 174 s; whole suite 98 → 138 s | No improvement in the median |
| Serious defects by stage (one day) | no baseline | 3 found in pre-merge review; 0 in post-merge QA of 12 exercised tasks | Suggestive; one batch |
| Rework after review | 8 of ~30 landed tasks needed ≥2 rounds (27%) | 5 of ~27 first reviews sent back (19%) | Not distinguishable; different definitions |
| Coordinator heartbeat | 27 runs/day at ~1.3 M tokens each; coordinator ≈11% of usage | 2–3 runs/day | Runs fell; the share did not visibly fall. A heartbeat cron is **off** by default here |
| Nightly red | n/a | 1 red, traced the same day to two tests that had only ever run on one operating system | Validated once (n = 1) |
| First limit reached | | Machine: longest wait 6.6 min. Lane: gate ≈5 min, landings every 15–20 min. Usage: ≈25% of the weekly allowance in a day with up to four developers | **Usage bound first** |
| Cost of the approach | | 163 of 788 non-merge commits (21%) and ≈22,000 added lines went to tooling in six days; improvement share of landings 33–35% against a ≤20% target | A real cost; the cap exists because of it |
| Bytes of instructions read per developer run | ≈40 KB fixed | ≈33 KB (−20%; arithmetic, not tokens); the goal of halving was missed | Lower |

### Threats to validity (read before copying a number)

- **Internal:** four interventions landed within a day of each other, together with a lower developer limit; the baseline day was
  feature-heavy and the later day tooling-heavy; the team was learning daily; several changes followed an unusually bad day (regression to
  the mean); baselines were hand counts while later values were scripted (one comparison was withdrawn).
- **External:** one team, one product, one machine, one family of models, one agent tool with its own limits; a new product with no legacy
  code or on-call load; a capped allowance shaped every decision (a pay-per-use team faces a different first limit); measured at three
  developers: **nothing here is evidence about eight or twenty.**
- **Construct:** a landing is not a unit of value (splitting tasks lowers usage per landing without saving anything); allowance points are a
  vendor-defined rounded measure; "serious defect" was judged by the agents who found them; there was no direct quality outcome yet, so
  every efficiency result lacks its guard measure.
- **Conclusion:** samples are tens of events with wide intervals; comparisons were chosen after seeing the data; the practice authors also
  collected and verified the data.

### Validity ledger: what to copy now, what to test first

| Practice | Status | Next test or what would prove it wrong |
|---|---|---|
| A working folder per agent | Adopted; sharing even one folder caused near-collisions and tests running against another copy's code | No baseline of a shared checkout exists and one is not worth the risk |
| One point of contact for the human (hub and spoke) | Adopted | The coordinator becomes the bottleneck; expect it at ~8+ agents |
| A different agent reviews, with probes and mutations | Adopted + measured (counts of finds, not a comparison) | First-pass rejection by tier; near zero means reviews are too shallow or lenient |
| Risk tiers decided by a script on touched files | Adopted; one real misclassification found and fixed (unknown files had been medium instead of highest) | Escapes per tier over a week |
| One landing lane; the gate tests the merged result | Adopted + measured: gate held a slot a median 4.7 min. "Every landing passed" is true by construction, so it is not evidence; the useful number, gate failures after approval, was not counted | Queue time exceeding gate time, or rising failures after approval |
| Machine slots for heavy runs (limit 2) | Adopted + measured (table above) | Typical wait >10 min or >2 retries a day |
| One logged retry on a known false-failure signature | Adopted; untested in practice (no retry was needed afterwards) | A retry that hides a real failure |
| Scoped check skipping unrelated tests | Adopted; **no median improvement** | Skip escapes >2 a week puts the full check back |
| Nightly full run on a clean machine | Adopted, validated once | A second night confirming the fix |

### Hosting options (only B was run)

| | A. One shared checkout | **B. Folder per agent (this tool)** | C. Container per agent | D. Several machines |
|---|---|---|---|---|
| Edit collisions | High (milder forms observed) | Removed for code; planning files still collided until single-writer rules | As B (reasoned) | As B; planning state needs one writer or a store |
| Process and port collisions | High | Managed with database and machine slots | Low | Low |
| Capacity | One machine | One machine; 128 heavy runs in ~4 h at three agents | Same hardware; per-container caps add no capacity | Grows with machines |
| Setup effort | None | Real: about a fifth of commits in six days | B plus image, volumes, wrapper; tooling tied to the host OS must be ported | C plus a lock service, credentials, remote launch, monitoring |
| Locks | Files on one disk | Atomic rename, process liveness, one clock | Same | Needs leases and fencing tokens |
| Usage cost | About the same in all four: agent usage dominates | | | |

B bought most of the isolation for tooling effort and no extra usage. Options C and D are proposals to test, not recipes.

### Scale triggers in full (all proposed; check in this order)

| Measure | Trigger | Response |
|---|---|---|
| Usage per landing against the allowance | Will not last the period at the current agent count | **Do not add agents**; cut usage per landing first (session length, model per tier, duplicate reports) |
| Independent streams of ready work | Fewer streams than agents | Do not add agents: extra agents add review load and waiting |
| Typical wait for a machine slot | >10 min, or >2 retries a day | More capacity: a hosted gate, then a second machine |
| Landing queue time vs gate time | Queue longer than the gate | Parallel gate runners or a merge queue |
| Waits for single-owner locks | Agents idle on a lock daily | Per-area ownership and locks |
| The owner's open decisions | Wait more than a day | Written decision limits for the product owner |
| An agent-caused incident outside its own folder | One | Containers or tighter permissions |

---

### Defaults at a glance (from the playbook; tune per project)

| Parameter | Default | Tune when |
|---|---|---|
| Developers | 3 | See [scaling](#scaling-beyond-one-machine) |
| Heavy-run slots | 2 | Waits over 10 min on a quiet machine: raise; load failures: lower |
| Slot wait timeout | 60 min | Never remove: it is the convoy backstop |
| Task size | half a day | Many review rounds on big diffs: smaller |
| Tech-lead project review | every 3 days, or on a design change | |
| QA batch | daily | QA finds defects review missed: consider QA before merge for user-facing paths |
| Improvement share | one slot, ≤20% of landings | Owner's call |
| Tier 0/1 escape limit | 2 a week | Over it: a wider tier-1 check |
| Flake retries | one logged, known signature, ≤2 a day | |
| Report lengths | final 5 · review 10 · hand-off 12 lines | |

---
name: ant-agents
description: Set up and run a small team of AI software agents (coordinator, product owner, tech lead, several developers, QA, UX, security gate) on any project, with enforced claims, reviews, a single landing lane and cheap long-term memory. Use when the user wants to form an agent team, run several dev agents in parallel with QA/PO/tech lead, start a "team" project, or asks about /team-start, /team-pause, the coordinator, tiers, or landing. Not for a single-agent task.
---

# ant-agents

A repository template plus one zero-dependency CLI (`tools/team.mjs`) that turns Claude Code into a small software
team. The owner talks only to the **coordinator**; the coordinator starts developers, reviewers, QA, tech lead and
product owner as sub-agents. Rules that matter (who may approve, who may land, what counts as a review) are checked by
the tool, not left to good behaviour. Background, evidence and diagrams: the repository README (github.com/nqkane/ant-agents).

This skill directory is the source: `assets/planning/` is the template planning repo, `scripts/new-project.mjs` copies it.

## 1. Decide which job this is

| The user wants… | Do |
|---|---|
| A new team for a project | §2 (create) |
| To run an existing team (a folder with `planning/config/team.json`) | §3 (operate) |
| Different roles, tiers, areas, rules | §4 (customize) |
| To know how it works / how to scale | point at the repository README and `references/` |

## 2. Create a team (never pick the answers yourself)

Prerequisites on the machine: Node 20+, git 2.28+, bash on PATH. Check with `node --version && git --version && bash --version`.
Missing → tell the user what to install; do not continue.

Ask the owner (one `AskUserQuestion`, ≤4 questions, recommended option first):
1. **Project folder** (absolute path, e.g. `~/Work/acme`). The team makes `<folder>/planning` and `<folder>/product`.
2. **Profile**: `lean` (2 developers, 1 heavy slot: a solo owner, small product) · `standard` (3 developers, 2 slots, recommended) · `full` (5 developers, 3 slots, needs a strong machine and a big usage allowance). Developers ≥ 2 always: the author of a task never reviews it.
3. **Stack**: `node` · `python` · `rust` · `go` · `generic` (adds allow-lists and tier lines for the stack).
4. **Areas** (the standalone parts, `name:kind` with kind app|service|lib; e.g. `web:app,api:service`; or `none` and add later).
Models per role default sensibly (strongest on tech lead, tier 2 developers); offer to change them only if asked.

Then run (flags skip the questions; `--yes` accepts defaults for the rest):

```bash
node <skill-dir>/scripts/new-project.mjs <folder> --profile standard --stack node --areas web:app,api:service --yes
```

It copies `assets/planning` to `<folder>/planning`, creates `<folder>/product/product.git` from the skeleton, proves the
gate, installs the hooks, runs the tool tests and `team doctor`, and makes the first commit. Report its output.
Then tell the owner: open Claude Code in `<folder>/planning`, run `/team-start`, and answer OD-001 (north star) and
OD-002 (stack). Optional plugins the roles use are listed in the planning `README.md`.

## 3. Operate

Everything runs from `<project>/planning` (the main session there *is* the coordinator via `.claude/settings.json`).
Rules load automatically from `CLAUDE.md` → `rules/shared.md`. Do not paraphrase them; read the file when unsure.

| Command | Purpose |
|---|---|
| `/team-start` | usage reading, recover unfinished work, refill developer slots |
| `/team-progress` | report only |
| `/team-pause` | checkpoint every agent, end-of-session review, archive, dashboard, commit |
| `/team-dashboard` | rebuild `dashboard.html` |
| `/team-rollup` | weekly: condense to `state/BRIEF.md`, archive, budget check |

If you are the main session in a `planning/` folder whose `config/team.json` has an empty `project`, the team is not
initialised: do §2 step "ask the owner", then `node tools/init.mjs <flags> --yes`.
Owner decisions live in `tracking/owner-decisions.md`; never decide scope, money, dates or releases for the owner.

## 4. Customize

- Roles: `.claude/agents/<role>.md` (one short file each; `developer.md` serves dev1..devN). Models: `config/team.json` → `models`.
- Risk: `config/tiers.json` (path pattern → tier 0/1/2; unknown path = 2; raise-only). Add the project's money/auth/schema paths.
- Areas and contracts: `config/areas.json`, `team area add <name> --kind service`.
- Rules: only `rules/project.md` (project-specific) and rule cards (`rules/cards/`, `config/cards.json`). Edit `rules/shared.md`
  only for process changes, and log each in `tracking/decisions.md`.
- Details and recipes (add a role, change team size, new stack, second machine): `references/customizing.md`.

## Guardrails (hold even if the user is in a hurry)
- No agent pays, signs up, emails, posts or files; release = clean QA report **and** the owner's explicit go.
- Never discard an agent's work: commit it as WIP on its branch and push.
- A saving never removes a gate or a quality measure.

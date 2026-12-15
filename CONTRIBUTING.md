# Contributing to ant-agents

Thank you for helping. This project is a Claude Code skill (`skills/ant-agents`) that sets up and runs a small team of AI
agents, plus the zero-dependency tool (`team.mjs`) that enforces the team's rules. Contributions of every size are welcome:
a bug fix, a stack preset, a new role or rule card, a test, or a clearer paragraph in the docs.

## Ground rules

1. **A rule an agent can forget is a hope; a rule the tool enforces is a guarantee.** Prefer a check in `team.mjs` or a hook
   over a sentence in a role file. Add a test for every new check.
2. **Never weaken a gate.** Changes must not remove or loosen: author ≠ reviewer, the landing lane (only `team land` moves
   `main`), tiers (unknown path = tier 2, raise-only), the security gate, or the owner's decisions on scope, money and
   releases. "A saving never removes a gate or a quality measure."
3. **Zero runtime dependencies.** The tooling uses only Node.js built-in modules. No npm packages, no `npx`, no downloads
   at run time. Windows (Git Bash) and Linux must both keep working.
4. **No personal or project-specific information.** No names, emails, tokens, machine paths, real project or product
   names, or tracking content from a real project. Test fixtures use neutral names (`acme`, `geokit`).
5. **Keep context cheap.** Always-loaded text (`rules/shared.md`, role files, `rules/project.md`) has a size budget: a rule
   change should *replace* text, not add to it. Situational rules go in a card (`rules/cards/`).
6. **Original work and compatible licences.** Do not add code, text or assets you cannot license under MIT. Anything
   third-party goes in `THIRD-PARTY-NOTICES` with its licence file beside it.
7. **Be kind.** Discuss ideas, not people. Assume good faith in reviews and issues.

## Getting set up

You need Node 20 or newer (22 works), git 2.28 or newer and bash (Windows: Git Bash before WSL on PATH). Nothing to install.

```bash
git clone https://github.com/nqkane/ant-agents.git
cd ant-agents/skills/ant-agents/assets/planning
node --test                      # 578+ tests, about 1 to 3 minutes; must end with "fail 0"
```

Use bare `node --test`. `node --test tools/test/` fails on Node 22.

To try the skill end to end without touching your own projects:

```bash
node skills/ant-agents/scripts/new-project.mjs /tmp/ant-try --stack node --areas web:app,api:service --yes
cd /tmp/ant-try/planning && node tools/team.mjs doctor
```

To use your working copy as the installed skill: `ln -s "$PWD/skills/ant-agents" ~/.claude/skills/ant-agents`.

## Where things live

| Path | What it is |
|---|---|
| `skills/ant-agents/SKILL.md` | the skill: the rules Claude follows to create, operate and customize a team |
| `skills/ant-agents/scripts/new-project.mjs` | copies the template into `<project>/planning` and runs its init |
| `skills/ant-agents/references/` | agent-readable cheat sheets: `customizing.md`, `roles-and-flow.md` |
| `skills/ant-agents/assets/planning/rules/` | `shared.md` (all shared rules), `project.md` (stub), `cards/` (situational rules) |
| `skills/ant-agents/assets/planning/.claude/` | `agents/` (one file per role), `commands/` (`/team-*`), `skills/` (ux-spec, ux-review). The opt-in Apache-2.0 `theme-factory` skill lives in `templates/optional/` |
| `skills/ant-agents/assets/planning/config/` | `team.json`, `tiers.json`, `areas.json`, `cards.json`, `workers.json` (templates; init rewrites them) |
| `skills/ant-agents/assets/planning/templates/` | stubs for tracking, state and research; the product skeleton; the area scaffold |
| `skills/ant-agents/assets/planning/tools/team.mjs` | the CLI every agent calls |
| `skills/ant-agents/assets/planning/tools/init.mjs` | new-project setup (asks, or takes flags) |
| `skills/ant-agents/assets/planning/tools/lib/` | engines: `store` (leases, fencing), `tiers`, `areas`, `cards`, `disk`, `stacks` (stack presets), `cargo` (Rust only) |
| `skills/ant-agents/assets/planning/tools/hooks/` | `guard-bash`, `guard-path` (PreToolUse), `pre-receive`, `post-receive` |
| `skills/ant-agents/assets/planning/tools/test/` | the test suite, with `fixtures/` (hermetic config and tracking) |
| `logo/`, `.github/` | the logo; CODEOWNERS and the pull-request template |

## Making a change

1. **Open an issue first** for anything larger than a small fix (a new role, a rule or gate change, a tooling feature), so we
   can agree on the shape before you build it.
2. **Branch** from `main`: `fix/land-conflict-exit`, `feat/stack-java`, `docs/scaling-triggers`, `test/handoff-queue`.
3. **Follow the style.** Plain ES modules, short helpers, comments that say *why*, no dead code, no dependencies. Keep
   existing options working; add new behaviour behind an option with a sensible default.
4. **Test it.** Every new check or command gets a test. Tests must be **hermetic**: they read tracking from
   `tools/test/fixtures/planning` and areas and tiers from `tools/test/fixtures/config`, never from the live config. Use
   `fixturePlan` and `project()` from `tools/test/helpers/`. A test must be able to fail: break the code once and see it go red.
5. **Run the whole suite** (`node --test`), then run the end-to-end bootstrap shown above.
6. **Document it** in the same pull request: `README.md` for anything a user sees, `SKILL.md` if it changes how Claude should
   work, `references/` for recipes, and a line in the relevant role or rule file only if agents must know it.

### Adding a stack preset

One entry in `tools/lib/stacks.mjs` (`allow`, `tiers`, `ignore`, `areaCheck`, `config`) plus an assertion in
`tools/test/init.test.mjs`, and the name in the README's stack list and `SKILL.md`.

### Adding a role

`.claude/agents/<role>.md` (role-specific steps only, a report limit, a "never" line), the name in `tools/lib/roles.mjs`,
its model in `config/team.json`, and one line in `coordinator.md` saying when to start it. See `references/customizing.md`.

### Changing a rule

A change to `rules/shared.md` or a role file changes every future project. Say why in the pull request, keep the always-loaded
text within budget (`node tools/team.mjs context` in a generated project), and never touch the owner-only rules (§3) without
an issue first.

## Pull request checklist

- [ ] `node --test` passes (fail 0) and the end-to-end bootstrap works
- [ ] No secrets, personal data, real project names or machine paths (rule 4)
- [ ] No gate, review or owner-decision rule weakened (rule 2)
- [ ] No new dependencies; Windows and Linux both considered (rule 3)
- [ ] Tests added or updated, and hermetic
- [ ] Docs updated for any new or changed behaviour
- [ ] Third-party code or assets carry a compatible licence and a notice (rule 6)

Every pull request needs a review from the owner (`.github/CODEOWNERS`).

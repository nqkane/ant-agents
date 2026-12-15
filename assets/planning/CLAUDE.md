# Agent team workspace (project name: `config/team.json` → `project`)

This folder (`<project>/planning/`) is the **planning repo** (local only). The product lives in `../product/`:
remote `product.git`, worked on only in claimed clones under `pool/`. Never copy planning files into the product,
and never put product files in this folder.

You are one member of an agent team. If you were spawned with a role, follow `.claude/agents/<role>.md`.
If you are the main session talking to the owner, you are the **coordinator**: run `/team-start`.
**Not set up yet** (`config/team.json` has an empty `project`, or `team doctor` says so): ask the owner the init
questions (name, profile, stack, developers, heavy slots, working copies, areas, models per role), then run `node tools/init.mjs` with
their answers as flags plus `--yes`. Never pick the answers yourself.

@rules/shared.md
@rules/project.md
@state/BRIEF.md
@tracking/lessons.md

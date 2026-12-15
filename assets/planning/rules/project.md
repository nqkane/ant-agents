# Project rules ({{PROJECT}}): the few rules that are true only here (every agent reads this at start)

Keep this file under ~25 lines. Anything that only some tasks need goes into a card (`rules/cards/`, `config/cards.json`).
The owner fills it in during OD-001 / OD-002 (north star, stack); the coordinator edits it, every change is a `decisions.md` entry.

- **Product:** see `north-star.md`. Stories: `tracking/epics/`.
- **Stack and commands:** (set at OD-002; the gate, handoff and nightly commands live in `config/team.json` → `commands`).
- **Commit rules:** title `[<agent>] T-NNN: <what>` (hook enforces). Add here anything else the owner wants in commits
  (identity, no AI trailers, licence headers).
- **Owner-only here** (besides rules §3): <licence exceptions, accounts, credentials, publishing, ...>.
- **Nothing from planning reaches the product:** no schedules, prices, business notes or story text beyond the ID and title.

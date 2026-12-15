# Owner decisions

Open entries only; decided ones are archived by `team archive`. Format: `## OD-NNN title`, `Status: open|decided`.
Team size and models were chosen at init (see `tracking/decisions.md`); change them in `config/team.json`.

## OD-001 North star
Status: open
Fill `north-star.md`: product, users, why distributed, out of scope, success numbers. Blocks all product work.

## OD-002 Technology stack
Status: open
Language/runtime per service, datastore, messaging, frontend. Recommendation: the tech lead drafts ADR-0002 with two
options and their costs once OD-001 is known. Blocks the gate steps and the first product task. Once decided: the
stack's install/test/build commands go into `config/team.json` → `commands` and the allow list in
`.claude/settings.json`, or background agents stall on permission prompts.

## OD-003 Product remote
Status: open
Today: local bare repo `../product/product.git` (a fencing hook allows only the landing command to move main). Option:
a private hosted repo with branch protection (only the lander may push main). Needs your account; agents never sign up.

## OD-004 Nightly run
Status: open
Recommendation: a scheduled task at 02:00 running `node tools/team.mjs nightly`, later inside a Linux container
(a different environment from the developers) once the image is cleared by security. Until then: on demand.

## OD-005 Fixture: a decided entry
Status: decided 2026-01-02
Not shown on the dashboard.

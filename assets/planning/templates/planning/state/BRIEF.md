# BRIEF: the project on one page (≤60 lines; every agent reads it at start)
Last roll-up: {{DATE}}
Written by the coordinator at each roll-up (`/team-rollup`). One line per fact, each with its source id; details only
through `node tools/team.mjs find <id>`. Nothing here that the tool can tell (status, owners, locks).

## Product (north-star.md)
- Not set yet: waiting for OD-001. Release rule: QA release report clean + the owner's go.

## Architecture (product docs/adr)
- Contracts-first monorepo: contracts/ services/ apps/ libs/ infra/ tests/; one gate scripts/check.sh (ADR-0001).
- Areas and who provides/consumes which contract: `team areas` (config/areas.json); none deployed yet.
- Stack: waiting for OD-002 (ADR-0002).

## Standing decisions (still in force; newest last)
- Planning and product are separate repos side by side; code moves only through the remote (decisions: Bootstrap).

## Epics
- Done: none · In flight: none · Next: set at the first sprint planning.

## Risks and owner waits
- OD-001 north star · OD-002 stack · OD-003 remote · OD-004 nightly machine

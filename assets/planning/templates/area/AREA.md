# Area: {{AREA}} ({{KIND}})

The one page an agent reads before working here, instead of the rest of the product. ≤40 lines; the tech lead keeps
it true (a change to it rides with the design that changes the area). Which contracts this area provides and
consumes is printed by `team task show` from the planning `config/areas.json`, not repeated here.

## Purpose
- <one line: what this {{KIND}} does for the user or for other areas>

## Owns
- Code in `{{DIR}}/` only. Its own data and `{{DIR}}/migrations/`; no other area reads its database.
- Talks to other areas only through `contracts/<name>/v<N>/`; never imports their code.

## Stack and commands (ADR-0002)
- Run locally: <command>
- Checks: `{{DIR}}/check.sh` (hand-off and landing run it, plus the contract tests). Keep it under a few minutes.

## Tests that belong here
- Unit and component tests, and this area's side of every contract test (provider: serves the cases;
  consumer: works against the fake generated from the contract).
- Never end-to-end tests: those live in `tests/e2e/` and belong to the integration area.

## Fakes
- <each consumed contract → its fake and where it lives; each fake has a row in planning integration-debt.md>

## Gotchas
- <short, durable facts that cost a past agent time>

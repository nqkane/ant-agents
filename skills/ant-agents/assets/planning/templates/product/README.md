# {{PROJECT}} (product)

Product code only. Planning, roles and tracking live in the separate local-only planning
repository; never copy planning files in here.

## Layout (distributed-system ready, stack chosen in ADR-0002)

| Path | Holds | Tier |
|---|---|---|
| `contracts/` | Versioned interfaces between deployables (`contracts/<name>/v<N>/`): API schemas, events, messages. The only thing services share. | 2 |
| `services/<name>/` | One deployable each. Owns its data and `migrations/`. Talks to others only through `contracts/`. Vendors behind adapters in `src/adapters/`. | 1 (auth/billing/limits: 2) |
| `apps/<name>/` | User-facing clients. | 1, user-facing |
| `libs/<name>/` | Shared code with no deployable of its own (keep small; prefer contracts). | 1 |
| `infra/` | Local compose, images, deploy config. | 2 |
| `tests/contract/` | Same cases run against the fake and the real adapter of every contract. | 0 |
| `tests/e2e/` | User-side specs, tagged by story. | 0 |
| `scripts/check.sh` | The one gate: `--area <dir>` (one area + contract tests), no args (all areas), `--full` (+ E2E, nightly). | 2 |
| `<area>/AREA.md`, `<area>/check.sh` | Each app, service and lib: its one-page brief and its own checks. | 1 |

## Rules that the code enforces
- Commit titles: `[<role>] T-123: <what>` (hook in `.githooks/`). Landing merges are `Land T-123: ...` and are made only by the landing command.
- Pushes to `main` are refused unless they come from the landing command holding the current landing lease.
- Configuration over code for business rules; every external vendor behind an adapter with a fake.

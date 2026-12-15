# ADR-0001: Repository layout for a distributed system

Status: accepted (bootstrap) · Owner: tech lead may amend

## Decision
Contracts-first monorepo: `contracts/` (versioned), `services/` (one deployable each, owning its data),
`apps/`, `libs/`, `infra/`, `tests/{contract,e2e}`. One gate script. Tier rules keyed on these paths.

## Why
- Services can later move to their own repos or machines without rewrites: they already share only contracts.
- Contract tests run the same cases against fake and real adapters, so "fakes allowed, debt recorded" stays honest.
- Path-based tiers need stable, meaningful paths; unknown paths default to the highest tier.

## Consequences
- A change to `contracts/` is tier 2 and needs a design approval; breaking changes get a new `v<N>`.
- Each service owns `migrations/`; a test database per task is built from them (no shared DB, no fixed ports).
- Each app, service and lib is an area with `AREA.md` (its brief) and `check.sh` (its checks). A task stays in one area;
  the gate runs that area plus the contract tests, and the nightly run adds end-to-end tests across areas.

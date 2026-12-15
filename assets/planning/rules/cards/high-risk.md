# Card: tier 2 work (money, auth, access, limits, schema, contracts, CI/gate, dependencies, infra)

## Before building (full path)
- Design approval D-NNN for this task, and tests written first by a separate agent from the story's "done when" text
  and the public API alone, without the implementation plan (the coordinator starts it; author ≠ test writer).
- Failure is explicit: an error is returned and state is left untouched; nothing panics, crashes or half-writes on bad input.
- Limits, enums and user text have one source; a drift test guards any unavoidable copy.

## Review checklist (≤10-line REVIEW note; evidence beyond the builder's)
1. **Done when:** a test fails without the change and passes with it; it isn't trivially true.
2. **Correctness:** degenerate input, boundaries, a dependency failing, error paths, retries and partial failure.
   Run the area's tests yourself on the handed-off commit (`git rev-parse HEAD`, clean tree).
3. **Mutation:** break the rule the change protects once; a test must go red. Probe every input path to it.
   Commit first (clean tree), then mutate; restore only the mutated file with `git checkout -- <path>`; never
   `git stash` nor checkout over uncommitted work; time-limit each run. A user-facing number keeps the comparison
   true (no rounding a refused value onto its limit).
4. **Attack what the fix trusts:** after fixing a money/access hole, test the client claims and caches it still believes.
5. **Architecture (≤5 points, skip what has nothing to say):** drift between areas, a path around the contract,
   what the next stories in the epic will need, a simpler design.
- Could not run what the verdict depends on → `Result: changes-requested`, and say why.
- Needs the owner (licence exception, direction, money): escalate through the coordinator; don't approve.

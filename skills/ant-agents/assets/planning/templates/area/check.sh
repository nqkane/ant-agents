#!/usr/bin/env bash
# {{AREA}} ({{KIND}}): this area's own checks. scripts/check.sh --area {{DIR}} runs it at hand-off and landing,
# followed by the contract tests. Add lint, unit, component and this area's contract-side tests (ADR-0002).
# Keep it fast and self-contained: no other area's code, no shared database, no fixed ports (use $TEST_DB_SLOT).
set -eu
cd "$(dirname "$0")"
echo "{{AREA}}: no checks yet (stack steps come with ADR-0002)"

#!/usr/bin/env bash
# End-to-end tests across areas, written by the integration role from each story's acceptance criteria, run on the
# integrated system. Nightly (scripts/check.sh --full) and integration tasks run this; area tasks never do.
set -eu
cd "$(dirname "$0")"
echo "e2e: no end-to-end tests yet (runner comes with ADR-0002)"

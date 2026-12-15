#!/usr/bin/env bash
# Contract tests: the same cases run against each provider and against the fake every consumer uses.
# Layout: tests/contract/<contract>/v<N>/ (cases) ; the runner comes with ADR-0002. Hand-off and landing run this.
set -eu
cd "$(dirname "$0")"
echo "contracts: no contract tests yet (ADR-0002)"

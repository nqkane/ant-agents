#!/usr/bin/env bash
# THE gate. Hand-off, landing and nightly all run this file (same checks early and late).
#   (no args)        every area's check + contract tests          (tasks without an area, platform tasks)
#   --area <dir>     base checks + <dir>/check.sh + contract tests (a task in one area: fast, only what it can break)
#   --full           everything + end-to-end tests                 (nightly; red stops all landings)
# Every step is timed; keep the output short. Each area owns its own <dir>/check.sh (stack steps: ADR-0002).
set -u
AREA=""; FULL=0
while [ $# -gt 0 ]; do
  case "$1" in --full) FULL=1 ;; --area) AREA="${2:-}"; shift ;; esac; shift
done
fail=0
step() { # step <name> <command...>
  local name=$1; shift; local t0=$(date +%s%N)
  if out=$("$@" 2>&1); then r=PASS; else r=FAIL; fail=1; fi
  local ms=$(( ($(date +%s%N) - t0) / 1000000 ))
  echo "STEP $name $r ${ms}ms"; [ $r = FAIL ] && echo "$out" | tail -n 30
}
no_conflict_markers() { ! git grep -nE '^(<<<<<<<|>>>>>>>) ' -- . ':!scripts/check.sh'; }
no_private_keys()     { ! git grep -nE 'BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY' -- . ':!scripts/check.sh'; }
no_env_files()        { ! git ls-files | grep -E '(^|/)\.env(\.|$)'; }
layout()              { for d in contracts services apps libs infra tests; do [ -d "$d" ] || { echo "missing $d/"; return 1; }; done; }
area_check()          { [ -f "$1/check.sh" ] || { echo "no $1/check.sh"; return 1; }; bash "$1/check.sh"; }

step conflict-markers no_conflict_markers
step private-keys     no_private_keys
step env-files        no_env_files
step layout           layout
if [ -n "$AREA" ] && [ $FULL = 0 ]; then
  step "area:$AREA" area_check "$AREA"
  [ "$AREA" != "tests/contract" ] && [ -f tests/contract/check.sh ] && step contract area_check tests/contract
else
  for f in apps/*/check.sh services/*/check.sh libs/*/check.sh; do
    [ -f "$f" ] && step "area:$(dirname "$f")" area_check "$(dirname "$f")"
  done
  [ -f tests/contract/check.sh ] && step contract area_check tests/contract
  [ $FULL = 1 ] && [ -f tests/e2e/check.sh ] && step e2e area_check tests/e2e
fi
echo "GATE $([ $fail = 0 ] && echo PASS || echo FAIL)"
exit $fail

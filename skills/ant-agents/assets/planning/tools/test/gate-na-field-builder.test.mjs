// T-422 builder cases (D-098 A1), beside the test writer's gate-na-field.test.mjs: the comment-only guard is an
// allow-list, so whitespace forms pass and anything that is not a text change of comment lines is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { project as base, gitIn } from './helpers/project.mjs';

const BRANCH = 'T-001-x';
function project() {
  const p = base([{ id: 'T-001', tier: 2, path: 'light', area: 'platform', owner: 'dev1', reviewer: 'dev2' }], { copies: ['wcx'] });
  p.claim('wcx', 'dev1', 'T-001');
  const setNa = (v) => p.team('task', 'set', 'T-001', `gateSelfTestNa=${v}`, '--by', 'coordinator');
  const handoff = () => p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
  return { ...p, setNa, handoff, d: p.wcs.wcx };
}

test('field set + tab-indented comments and blank lines only → hand-off passes, reason in the HANDOFF block', () => {
  const p = project();
  try {
    assert.equal(p.setNa('comments only').status, 0);
    p.work('wcx', BRANCH, { 'scripts/check.sh': '#!/bin/sh\n\t# tab comment\n \t \n\t\nexit 0\n' });
    const h = p.handoff(); assert.equal(h.status, 0, h.out);
    assert.match(p.note('T-001'), /gate self-test: not applicable \(coordinator\): comments only/);
  } finally { p.done(); }
});

test('field set + a mode-only change of check.sh → refused (not a text change), nothing pushed', () => {
  const p = project();
  try {
    assert.equal(p.setNa('comments only').status, 0);
    gitIn(p.d, 'checkout', '-q', '-b', BRANCH, 'origin/main');
    fs.chmodSync(path.join(p.d, 'scripts/check.sh'), 0o755); gitIn(p.d, 'add', 'scripts/check.sh'); gitIn(p.d, 'commit', '-q', '-m', '[dev1] T-001: mode');
    const h = p.handoff(); assert.notEqual(h.status, 0, h.out); assert.match(h.out, /comment-only/, h.out);
    assert.equal(p.remoteHas(BRANCH), false);
  } finally { p.done(); }
});

test('field set + check.sh deleted → refused (not comment-only)', () => {
  const p = project();
  try {
    assert.equal(p.setNa('comments only').status, 0);
    gitIn(p.d, 'checkout', '-q', '-b', BRANCH, 'origin/main');
    gitIn(p.d, 'rm', '-q', 'scripts/check.sh'); gitIn(p.d, 'commit', '-q', '-m', '[dev1] T-001: rm');
    const h = p.handoff(); assert.notEqual(h.status, 0, h.out); assert.match(h.out, /comment-only/, h.out);
  } finally { p.done(); }
});

test('a blank reason is refused at set (row unchanged); a set reason is trimmed and shown by task show', () => {
  const p = project();
  try {
    const r = p.setNa('   '); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /needs a reason/);
    assert.equal(p.row('T-001').gateSelfTestNa, undefined, 'nothing written');
    assert.equal(p.setNa('  typo fixed  ').status, 0);
    assert.equal(p.row('T-001').gateSelfTestNa, 'typo fixed');
    assert.match(p.team('task', 'show', 'T-001').out, /gate self-test not applicable \(coordinator\): typo fixed/);
  } finally { p.done(); }
});

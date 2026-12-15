// The whole task flow on a fresh project, driven only through the tool (the onboarding task T-001 as a test):
// claim → build → hand-off → review → land → QA → acceptance. Status follows the evidence; the refusals hold.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixturePlan } from './helpers/plan.mjs';


test('flow: T-001 from to-do to accepted; status follows evidence; refusals hold', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-test-'));
  try {
    const planning = path.join(parent, 'toy', 'planning'); fixturePlan(planning);
    const env = { ...process.env, TEAM_INIT_NO_TESTS: '1' }; delete env.TEAM_STATE_DIR;
    const node = (args, cwd = planning) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env });
    const team = (...a) => { const r = node(['tools/team.mjs', ...a]); return { ...r, out: `${r.stdout}${r.stderr}` }; };
    const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
    const status = () => /\[([a-z-]+)\]/.exec(team('task', 'show', 'T-001').stdout)[1];
    assert.equal(node(['tools/init.mjs', '--yes']).status, 0);

    // next: ready work only; a dependent task is blocked, a full-path task waits for its design
    team('task', 'add', '--title', 'Depends on the toy', '--path', 'light', '--area', 'platform', '--deps', 'T-001');
    team('task', 'add', '--title', 'Needs a design', '--path', 'full', '--tier', '1', '--area', 'web');
    let n = team('next').stdout;
    assert.match(n, /START T-001 t0 light/); assert.match(n, /Blocked \(1\): T-002←T-001/); assert.match(n, /DESIGN batch[^\n]*T-003/);
    assert.doesNotMatch(n, /QA batch|ACCEPTANCE batch/, 'no batch on an empty queue');
    team('task', 'set', 'T-003', 'design=D-001'); assert.match(team('next').stdout, /START T-003 @web t1 full/);

    team('task', 'set', 'T-001', 'status=in-progress', 'owner=dev1', 'reviewer=dev2');
    team('agent', 'start', 'dev1', '--role', 'developer', '--task', 'T-001', '--model', 'sonnet');
    assert.doesNotMatch(team('next').stdout, /T-001 /, 'a task with a running agent is not offered again');
    const wc1 = /wc=(.+)/.exec(team('pool', 'claim', '--holder', 'dev1', '--task', 'T-001').stdout)[1].trim();
    git(wc1, 'checkout', '-q', '-b', 'T-001-toy', 'origin/main');
    fs.appendFileSync(path.join(wc1, 'docs', 'adr', '0001-repository-layout.md'), '\ntoy line\n');
    git(wc1, 'add', 'docs/adr/0001-repository-layout.md');
    assert.notEqual(git(wc1, 'commit', '-q', '-m', 'bad title').status, 0, 'commit hook refuses a bad title');
    assert.equal(git(wc1, 'commit', '-q', '-m', '[dev1] T-001: toy docs line').status, 0);
    assert.notEqual(git(wc1, 'push', '-q', 'origin', 'HEAD:refs/heads/main').status, 0, 'main refuses a direct push');

    assert.equal(team('handoff', 'T-001', '--wc', wc1, '--by', 'dev1').status, 0);
    assert.equal(status(), 'in-review', 'a passing hand-off moves the task to in-review');
    team('agent', 'stop', 'dev1', '--tokens', '42,000'); // its copy is clean and pushed: freed at stop (D-041)
    assert.match(team('next').stdout, /REVIEW T-001 → dev2 review\+land/);

    assert.match(team('note', 'T-001', '--by', 'dev1', '--kind', 'review', 'Result: approved').out, /own task/);
    assert.match(team('note', 'T-001', '--by', 'dev2', '--kind', 'review', 'looks fine').out, /starts with "Result:/);
    team('note', 'T-001', '--by', 'dev3', '--kind', 'review', 'Result: approved');
    assert.equal(status(), 'in-review', 'only the assigned reviewer moves the status');
    assert.match(team('task', 'set', 'T-001', 'status=approved').out, /needs --by/);
    assert.match(team('task', 'set', 'T-001', 'status=approved', '--by', 'dev1').out, /author cannot approve/);

    team('agent', 'start', 'dev2', '--role', 'developer', '--model', 'sonnet'); // a claim needs a running agent (D-041)
    const wc2 = /wc=(.+)/.exec(team('pool', 'claim', '--holder', 'dev2', '--task', 'T-001').stdout)[1].trim();
    git(wc2, 'checkout', '-q', 'T-001-toy');
    team('note', 'T-001', '--by', 'dev2', '--kind', 'review', 'Result: approved\nran: gate; docs only');
    assert.equal(status(), 'approved');
    assert.match(team('land', 'T-001', '--wc', wc1, '--by', 'dev1').out, /nobody lands their own task/);
    const land = team('land', 'T-001', '--wc', wc2, '--by', 'dev2');   // review and landing in one run, no coordinator turn
    assert.match(land.out, /LANDED T-001/); assert.equal(status(), 'merged');
    assert.match(land.out, new RegExp(`freed ${path.basename(wc2)} \\(dev2\\)`));
    assert.match(team('pool', 'list').stdout, new RegExp(`${path.basename(wc2)}: free`), 'landing frees the lander\'s own copy of the landed task (D-074 R2)');

    n = team('next').stdout;
    assert.match(n, /QA batch[^\n]*T-001/); assert.match(n, /START T-002 @platform/, 'the dependent task is ready once its dependency landed');
    const cost = team('cost', '--days', '7').stdout;
    assert.match(cost, /1 agent runs \(0 without a token count = 0%\) · 42k tokens · 1 landings · 42k per landing/);
    assert.match(cost, /By role: developer 42k/); assert.match(cost, /By model: sonnet 42k/);
    team('agent', 'stop', 'dev2', '--tokens', '1000');
    assert.match(team('pool', 'list').stdout, /wc-1: free[\s\S]*wc-2: free/, 'agent stop frees the clean copies');

    team('note', 'T-001', '--by', 'qa', '--kind', 'qa', 'PASS: docs line present on main');
    assert.equal(status(), 'qa-passed');
    team('note', 'T-001', '--by', 'product-owner', '--kind', 'acceptance', 'accepted');
    assert.equal(status(), 'accepted');
    assert.match(team('doctor').stdout, /doctor: all clear/);
  } finally { fs.rmSync(parent, { recursive: true, force: true, maxRetries: 3 }); }
});

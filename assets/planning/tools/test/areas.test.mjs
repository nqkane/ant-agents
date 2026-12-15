// Areas: a product of several standalone services. Classifier rules, then the real flow on a fresh project:
// a task stays in its area, the gate runs only that area (+ contract tests), contract changes name their consumers,
// per-area parallel limits and models, and adding a service later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixturePlan } from './helpers/plan.mjs';
import * as A from '../lib/areas.mjs';


test('areas lib: first match wins, shared areas, boundary, contract impact, config problems', () => {
  const areas = A.load({ areas: [
    { name: 'web', kind: 'app', consumes: ['orders'] }, { name: 'orders', kind: 'service', provides: ['orders'], consumes: ['rank'] },
    { name: 'ranker', kind: 'service', provides: ['rank'] }, ...A.sharedAreas()] });
  assert.equal(A.areaOf('apps/web/src/App.tsx', areas), 'web');
  assert.equal(A.areaOf('services\\orders\\api.py', areas), 'orders');
  assert.equal(A.areaOf('contracts/orders/v1/openapi.yaml', areas), 'contracts');
  assert.equal(A.areaOf('tests/contract/orders/v1/cases.json', areas), 'contracts');
  assert.equal(A.areaOf('tests/e2e/checkout.spec.ts', areas), 'integration');
  assert.equal(A.areaOf('README.md', areas), 'platform');
  assert.equal(A.areaOf('services/README.md', areas), 'platform');
  assert.equal(A.areaOf('services/billing/x.py', areas), null, 'a service not in the map is unassigned');
  const b = A.boundary(['services/orders/a.py', 'apps/web/b.ts', 'services/billing/c.py'], 'orders', areas);
  assert.deepEqual(b.outside, [{ file: 'apps/web/b.ts', area: 'web' }]); assert.deepEqual(b.unassigned, ['services/billing/c.py']);
  assert.deepEqual(A.boundary(['apps/web/b.ts'], '', areas), { outside: [], unassigned: [] }, 'tasks without area are not checked');
  assert.deepEqual(A.contractImpact(['contracts/orders/v2/openapi.yaml'], areas), [{ contract: 'orders', providers: ['orders'], consumers: ['web'] }]);
  assert.deepEqual(A.problems(areas), []);
  assert.match(A.problems(A.load({ areas: [{ name: 'web', kind: 'app', consumes: ['ghost'] }] })).join(), /no area provides/);
  assert.match(A.problems(A.load({ areas: [{ name: 'x', kind: 'app' }, { name: 'x', kind: 'app' }] })).join(), /twice/);
});


test('areas flow: three services, one area per task, area-scoped gate, contract consumers, add a service', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'areas-test-'));
  try {
    const planning = path.join(parent, 'shop', 'planning'); fixturePlan(planning);
    const env = { ...process.env, TEAM_INIT_NO_TESTS: '1' }; delete env.TEAM_STATE_DIR;
    const node = (args) => spawnSync(process.execPath, args, { cwd: planning, encoding: 'utf8', env });
    const team = (...a) => { const r = node(['tools/team.mjs', ...a]); return { ...r, out: `${r.stdout}${r.stderr}` }; };
    const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
    const init = node(['tools/init.mjs', '--areas', 'web:app,orders:service,ranker:service', '--yes']);
    assert.equal(init.status, 0, init.stdout + init.stderr);

    // the map: consumes/provides are set by the tech lead's design; here by hand
    const af = path.join(planning, 'config', 'areas.json'); const doc = JSON.parse(fs.readFileSync(af, 'utf8'));
    for (const a of doc.areas) {
      if (a.name === 'web') a.consumes = ['orders'];
      if (a.name === 'orders') { a.provides = ['orders']; a.consumes = ['rank']; a.maxParallel = 1; }
      if (a.name === 'ranker') { a.provides = ['rank']; a.model = 'opus'; }
    }
    fs.writeFileSync(af, JSON.stringify(doc, null, 2));
    // task add computes the tier from the area's paths (T-322); unknown = tier 2, so this project's tier rules name
    // its services (the contracts folder stays unknown = tier 2)
    const tf = path.join(planning, 'config', 'tiers.json'); const tiers = JSON.parse(fs.readFileSync(tf, 'utf8'));
    tiers.rules.push({ pattern: 'services/**', tier: 1 });
    fs.writeFileSync(tf, JSON.stringify(tiers, null, 2));
    assert.match(team('areas').stdout, /orders\s+service\s+services\/orders/);
    assert.match(team('areas', '--contract', 'orders').stdout, /provider orders · consumers web/);
    assert.match(team('doctor').stdout, /doctor: all clear/);

    // every product task has an area
    assert.match(team('task', 'add', '--title', 'No area').out, /need --area/);
    assert.match(team('task', 'add', '--title', 'Bad', '--area', 'billing').out, /unknown area/);
    team('task', 'add', '--title', 'Orders endpoint', '--area', 'orders', '--path', 'light');      // T-002
    team('task', 'add', '--title', 'Orders cache', '--area', 'orders', '--path', 'light');         // T-003
    team('task', 'add', '--title', 'Ranker model', '--area', 'ranker', '--path', 'light');         // T-004
    team('task', 'add', '--title', 'Orders contract v2', '--area', 'contracts', '--path', 'light'); // T-005

    let n = team('next').stdout;
    assert.match(n, /START T-002 @orders/); assert.match(n, /Waiting for their area \(maxParallel\): T-003@orders/);
    assert.match(n, /START T-004 @ranker t1 light → developer \(opus\)/, 'area model for tier 0/1');

    // the brief comes with the task
    const show = team('task', 'show', 'T-002').stdout;
    assert.match(show, /area: orders \(service\) · works only in: services\/orders\/\*\* · check: bash scripts\/check\.sh --area services\/orders$/m, "the gate's own command (T-071)");
    assert.match(show, /contracts: provides orders · consumes rank/); assert.match(show, /# Area: orders \(service\)/);

    // a task that leaves its area is refused before anything runs
    team('task', 'set', 'T-002', 'status=in-progress', 'owner=dev1', 'reviewer=dev2');
    team('agent', 'start', 'dev1', '--role', 'developer', '--task', 'T-002'); // a claim needs a running agent (D-041)
    const wc = /wc=(.+)/.exec(team('pool', 'claim', '--holder', 'dev1', '--task', 'T-002').stdout)[1].trim();
    git(wc, 'checkout', '-q', '-b', 'T-002-orders', 'origin/main');
    fs.appendFileSync(path.join(wc, 'services', 'orders', 'AREA.md'), '\n- Purpose: orders\n');
    fs.appendFileSync(path.join(wc, 'apps', 'web', 'AREA.md'), '\n- sneaky\n');
    git(wc, 'add', 'services/orders/AREA.md', 'apps/web/AREA.md'); git(wc, 'commit', '-q', '-m', '[dev1] T-002: orders + web');
    const leak = team('handoff', 'T-002', '--wc', wc, '--by', 'dev1');
    assert.notEqual(leak.status, 0); assert.match(leak.out, /apps\/web\/AREA\.md\s+\(area web\)/); assert.match(leak.out, /Split it/);

    // inside the area: the gate runs only that area and the contract tests
    git(wc, 'reset', '-q', '--hard', 'HEAD~1');
    fs.appendFileSync(path.join(wc, 'services', 'orders', 'AREA.md'), '\n- Purpose: orders\n');
    git(wc, 'add', 'services/orders/AREA.md'); git(wc, 'commit', '-q', '-m', '[dev1] T-002: orders brief');
    const h = team('handoff', 'T-002', '--wc', wc, '--by', 'dev1');
    assert.equal(h.status, 0, h.out);
    assert.match(h.out, /STEP area:services\/orders PASS/); assert.match(h.out, /STEP contract PASS/);
    assert.doesNotMatch(h.out, /area:apps\/web|area:services\/ranker|STEP e2e/, 'other areas and E2E are not run');
    assert.match(h.out, /area orders/);

    // a contract change names its consumers in the hand-off
    team('task', 'set', 'T-005', 'status=in-progress', 'owner=dev2', 'reviewer=dev1');
    team('agent', 'start', 'dev2', '--role', 'developer', '--task', 'T-005');
    const wc2 = /wc=(.+)/.exec(team('pool', 'claim', '--holder', 'dev2', '--task', 'T-005').stdout)[1].trim();
    git(wc2, 'checkout', '-q', '-b', 'T-005-contract', 'origin/main');
    fs.mkdirSync(path.join(wc2, 'contracts', 'orders', 'v2'), { recursive: true });
    fs.writeFileSync(path.join(wc2, 'contracts', 'orders', 'v2', 'schema.json'), '{}\n');
    git(wc2, 'add', 'contracts/orders/v2/schema.json'); git(wc2, 'commit', '-q', '-m', '[dev2] T-005: orders v2');
    const c = team('handoff', 'T-005', '--wc', wc2, '--by', 'dev2');
    assert.equal(c.status, 0, c.out); assert.match(c.out, /contract orders: provider orders · consumers to update web/);
    assert.doesNotMatch(c.out, /area:services\//, 'a contracts task runs the contract tests, not every area');

    // a new standalone service later
    const add = team('area', 'add', 'billing', '--kind', 'service');
    assert.match(add.out, /added area billing \(service\) at services\/billing/); assert.match(add.out, /Scaffold area billing/);
    assert.match(team('areas').stdout, /billing\s+service\s+services\/billing/);
    assert.match(team('task', 'show', 'T-006').stdout, /@billing/);
    const order = JSON.parse(fs.readFileSync(af, 'utf8')).areas.map((a) => a.name);
    assert.ok(order.indexOf('billing') < order.indexOf('contracts'), 'deployables stay before the shared areas');
    assert.match(team('doctor').stdout, /doctor: all clear|claim/);
  } finally { fs.rmSync(parent, { recursive: true, force: true, maxRetries: 3 }); }
});

// T-348 (D-086 item 1), written before the build: one function reads an area's hand-off queue depth.
// Contract for the builder: `handoffDepth(area)` in lib/areas.mjs takes an entry of `load()` (or undefined) and
// returns an integer 1..3. Honoured only for kind app|service|lib whose maxParallel is not 1; ceiling 3 in code.
test('areas lib: handoffDepth: default 1, honoured on deployables only, ceiling 3, bad values → 1', () => {
  assert.equal(typeof A.handoffDepth, 'function', 'lib/areas.mjs exports handoffDepth');
  const one = (a) => A.handoffDepth(A.load({ areas: [a] })[0]);
  assert.equal(one({ name: 'kernel', kind: 'lib' }), 1, 'default 1');
  assert.equal(one({ name: 'kernel', kind: 'lib', maxHandoffQueue: 3 }), 3, '3 on a lib');
  assert.equal(one({ name: 'kernel', kind: 'lib', maxHandoffQueue: 2 }), 2);
  assert.equal(one({ name: 'orders', kind: 'service', maxHandoffQueue: 2 }), 2, 'service');
  assert.equal(one({ name: 'web', kind: 'app', maxHandoffQueue: 3 }), 3, 'app');
  assert.equal(one({ name: 'kernel', kind: 'lib', maxHandoffQueue: 7 }), 3, 'ceiling 3 in code');
  assert.equal(one({ name: 'kernel', kind: 'lib', maxHandoffQueue: 4 }), 3, 'ceiling 3 in code');
  for (const bad of [0, -1, '3', 2.5, null, true, [3], NaN]) assert.equal(one({ name: 'kernel', kind: 'lib', maxHandoffQueue: bad }), 1, `not an integer ≥1 (${JSON.stringify(bad)}) → 1`);
  assert.equal(one({ name: 'kernel', kind: 'lib', maxParallel: 1, maxHandoffQueue: 3 }), 1, 'maxParallel 1 → 1');
  assert.equal(one({ name: 'kernel', kind: 'lib', maxParallel: 2, maxHandoffQueue: 3 }), 3, 'maxParallel 2 honours it');
  assert.equal(one({ name: 'deps', kind: 'platform', paths: ['Cargo.lock'], maxHandoffQueue: 3 }), 1, 'deps (platform) → 1');
  assert.equal(one({ name: 'deps', kind: 'platform', paths: ['Cargo.lock'], maxParallel: 2, maxHandoffQueue: 3 }), 1, 'platform → 1 even with maxParallel 2');
  for (const s of A.sharedAreas()) assert.equal(A.handoffDepth(A.load({ areas: [{ ...s, maxHandoffQueue: 3, maxParallel: 3 }] })[0]), 1, `${s.name} (${s.kind}) is 1 whatever the file says`);
  assert.equal(A.handoffDepth(undefined), 1, 'unknown area → 1');
  assert.equal(A.handoffDepth(null), 1, 'unknown area → 1');
});

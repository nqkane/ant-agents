// T-348 (D-086): per-area hand-off queue and the landing checks that replace the wait. Written before the build by
// the tester, from D-086 and the CLI surface only (`handoff`, `land`, `areas`, `doctor`, `metrics`, `task set`).
// Real temp git repos and the real store, as area-handoff-window.test.mjs; no fake git. Each test runs a copied
// tool on a throwaway project whose config/areas.json is the planning one with `maxHandoffQueue` set per test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const LINES = Array.from({ length: 10 }, (_, i) => `line ${i}`);
const text = (lines) => lines.join('\n') + '\n';
const edit = (i, v) => text(LINES.map((l, j) => (j === i ? v : l)));

// A project: tools + config + a task list, product remote (bare) with one commit, pool copies cloned from it.
// depth: { area: maxHandoffQueue } written into the copied config/areas.json.
function project(tasks = [], { cfg: cfgPatch = {}, depth = {}, copies = ['wcx'] } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't348-'));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 2, path: 'light', kind: 'product', status: 'in-progress', ...t })).join('\n') + '\n');
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', heavySlots: 2, pool: { ...cfg.pool, dir: 'pool', copies },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] } }, cfgPatch);
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const af = path.join(tmp, 'config', 'areas.json'); const areas = JSON.parse(fs.readFileSync(af, 'utf8'));
  for (const a of areas.areas) { delete a.maxHandoffQueue; if (a.name in depth) a.maxHandoffQueue = depth[a.name]; }
  fs.writeFileSync(af, JSON.stringify(areas, null, 2));
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  gitIn(seed, 'init', '-q', '-b', 'main');
  const seedFiles = { 'crates/acme-kernel/src/lib.rs': 'base\n', 'crates/acme-doc/src/lib.rs': 'base\n', 'crates/acme-kernel/src/shared.rs': text(LINES),
    'Cargo.lock': text(LINES), 'crates/acme-kernel/Cargo.lock': text(LINES), 'contracts/kernel-api/v1/api.md': 'base\n' };
  for (const [f, c] of Object.entries(seedFiles)) { fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true }); fs.writeFileSync(path.join(seed, f), c); }
  gitIn(seed, 'add', '.'); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wcs = Object.fromEntries(copies.map((c) => { const d = path.join(tmp, 'pool', c); gitIn(tmp, 'clone', '-q', 'remote.git', d); for (const [k, v] of Object.entries(ID)) gitIn(d, 'config', k, v); return [c, d]; }));
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100' };
  const run = (tool, ...a) => { const r = spawnSync(process.execPath, [tool, ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 90_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const team = (...a) => run(path.join(tmp, 'tools', 'team.mjs'), ...a);
  const teamAsync = (...a) => new Promise((res) => {
    const c = spawn(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, env });
    let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (status) => res({ status, out }));
  });
  const status = (id) => /\[([a-z-]+)\]/.exec(team('task', 'show', id).stdout)?.[1];
  const commit = (cwd, files, msg) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); } gitIn(cwd, 'add', ...Object.keys(files)); gitIn(cwd, 'commit', '-q', '-m', msg); };
  const logDir = path.join(tmp, 'state', 'logs');
  const readLog = (name) => { const f = path.join(logDir, `${name}.jsonl`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  const allLogRows = () => (fs.existsSync(logDir) ? fs.readdirSync(logDir).filter((f) => f.endsWith('.jsonl')).flatMap((f) => readLog(f.replace(/\.jsonl$/, '')).map((r) => ({ log: f, ...r }))) : []);
  const note = (id) => { const f = path.join(tmp, 'tracking', 'notes', `${id}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  const remoteHas = (branch) => gitIn(tmp, '--git-dir', 'remote.git', 'rev-parse', '--verify', '-q', `refs/heads/${branch}`).status === 0;
  const mainSha = () => gitIn(tmp, '--git-dir', 'remote.git', 'rev-parse', 'refs/heads/main').stdout.trim();
  const mainFile = (f) => gitIn(tmp, '--git-dir', 'remote.git', 'show', `main:${f}`).stdout;
  // a hand-off mark written straight into the store (as a hand-off in another process would hold it)
  const mark = (key, task, pid, ttlMs = 3600000) => {
    const js = `const s = await import(${JSON.stringify(path.join(tmp, 'tools', 'lib', 'store.mjs'))}); s.transact((x) => { const token = ++x.fence; x.locks[${JSON.stringify(key)}] = { holder: 'devz', token, since: Date.now(), expiresAt: Date.now() + ${ttlMs}, task: ${JSON.stringify(task)}, pid: ${pid}, host: ${JSON.stringify(os.hostname())} }; });`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', js], { cwd: tmp, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr);
  };
  return { tmp, wcs, wc: wcs[copies[0]], env, run, team, teamAsync, status, commit, readLog, allLogRows, note, remoteHas, mainSha, mainFile, mark, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

const row = (id, area, st, extra = {}) => ({ id, title: id, area, owner: 'dev1', reviewer: 'dev2', status: st, ...extra });
// A branch of the task in the copy from the latest origin/main, one commit (default: a new file in the area's folder).
const branchWork = (p, wc, id, files) => {
  gitIn(wc, 'fetch', '-q', 'origin'); gitIn(wc, 'checkout', '-q', '-b', `${id}-x`, 'origin/main');
  p.commit(wc, files || { [`crates/acme-kernel/src/${id}.rs`]: `${id}\n` }, `[dev] ${id}: work`);
};
// ... and pushed, ready for `land` (the row is approved in the task list)
const ready = (p, wc, id, files) => { branchWork(p, wc, id, files); assert.equal(gitIn(wc, 'push', '-q', '-u', 'origin', `HEAD:refs/heads/${id}-x`).status, 0); };
// A refused hand-off leaves nothing behind: no push, no HANDOFF block, no status change, no check run.
const noTrace = (p, id, before) => {
  assert.equal(p.status(id), before, `${id} keeps its status`);
  assert.equal(p.remoteHas(`${id}-x`), false, 'no push of the branch');
  assert.doesNotMatch(p.note(id), /HANDOFF/, 'no HANDOFF block');
  assert.deepEqual(p.readLog('runs').filter((r) => r.task === id), [], 'no check run');
};
// The copy is back on the task branch, clean, with no land/ branch left (D-086 3a: "copy back on its branch").
const copyRestored = (wc, id) => {
  assert.equal(gitIn(wc, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), `${id}-x`, 'copy back on its branch');
  assert.equal(gitIn(wc, 'status', '--porcelain').stdout, '', 'clean tree');
  assert.equal(gitIn(wc, 'rev-parse', '--verify', '-q', `refs/heads/land/${id}`).status, 1, 'no land/ branch left');
};

// ================================================================ 1. depth per area, read by `areas` and `doctor`

test('areas: prints use/depth per area (kernel 2/3 with two tasks queued, doc 0/1 by default)', () => {
  const p = project([row('T-001', 'kernel', 'in-review'), row('T-002', 'kernel', 'approved'), row('T-003', 'kernel', 'in-progress')], { depth: { kernel: 3 } });
  try {
    const out = p.team('areas').stdout;
    assert.match(out, /^kernel\b.*\b2\/3\b/m, out);
    assert.match(out, /^doc\b.*\b0\/1\b/m, out);
    assert.match(out, /^contracts\b.*\b0\/1\b/m, 'single-owner area shows depth 1');
  } finally { p.done(); }
});

test('doctor: a maxHandoffQueue that is not honoured is reported (7 on a lib, 3 on contracts); an honoured 3 is not', () => {
  const p = project([], { depth: { kernel: 7, contracts: 3, commands: 3 } });
  try {
    const out = p.team('doctor').out;
    const lines = out.split('\n').filter((l) => /maxHandoffQueue/.test(l));
    assert.ok(lines.some((l) => /\bkernel\b/.test(l)), `kernel 7 → 3 reported:\n${out}`);
    assert.ok(lines.some((l) => /\bcontracts\b/.test(l)), `contracts 3 → 1 reported:\n${out}`);
    assert.ok(!lines.some((l) => /\bcommands\b/.test(l)), `commands 3 is honoured, not reported:\n${out}`);
  } finally { p.done(); }
});

// ================================================================ 2. hand-off: the queue

test('hand-off depth 3: the third task passes; the fourth is refused naming the three tasks, the depth and "hand off after one lands"', () => {
  const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' }),
    row('T-003', 'kernel', 'approved', { owner: 'dev3', reviewer: 'dev4' }), row('T-004', 'kernel', 'in-progress', { owner: 'dev5' })],
  { depth: { kernel: 3 }, copies: ['wcx', 'wcy'] });
  try {
    branchWork(p, p.wcs.wcx, 'T-001');
    const third = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(third.status, 0, third.out); assert.equal(p.status('T-001'), 'in-review');
    branchWork(p, p.wcs.wcy, 'T-004');
    const fourth = p.team('handoff', 'T-004', '--wc', 'wcy', '--by', 'dev5');
    assert.notEqual(fourth.status, 0, fourth.out);
    for (const id of ['T-001', 'T-002', 'T-003']) assert.match(fourth.out, new RegExp(id), `names ${id}`);
    assert.match(fourth.out, /\b3\b/, 'names the depth'); assert.match(fourth.out, /hand off after one lands/i);
    noTrace(p, 'T-004', 'in-progress');
  } finally { p.done(); }
});

test('hand-off depth 1 (default): the second task is refused with today\'s message, naming the task and its reviewer', () => {
  const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' })]);
  try {
    branchWork(p, p.wc, 'T-001');
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /T-002/); assert.match(r.out, /dev4/);
    assert.match(r.out, /one task of an area between hand-off and landing/);
    noTrace(p, 'T-001', 'in-progress');
  } finally { p.done(); }
});

test('hand-off depth 3 asked on a single-owner area (contracts) or a missing areas file → depth 1', () => {
  const p = project([row('T-001', 'contracts', 'in-progress'), row('T-002', 'contracts', 'in-review', { owner: 'dev3', reviewer: 'dev4' })], { depth: { contracts: 3 } });
  try {
    branchWork(p, p.wc, 'T-001', { 'contracts/kernel-api/v1/api.md': 'T-001\n' });
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /T-002/);
    noTrace(p, 'T-001', 'in-progress');
  } finally { p.done(); }
  const q = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' })], { depth: { kernel: 3 } });
  try {
    fs.rmSync(path.join(q.tmp, 'config', 'areas.json'));
    branchWork(q, q.wc, 'T-001');
    const r = q.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, `missing config → depth 1: ${r.out}`); assert.match(r.out, /T-002/);
  } finally { q.done(); }
});

test('hand-off depth 2: own re-hand-off is not counted against the queue', () => {
  const p = project([row('T-001', 'kernel', 'in-review'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' })], { depth: { kernel: 2 } });
  try {
    branchWork(p, p.wc, 'T-001');
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(r.status, 0, r.out); assert.equal(p.status('T-001'), 'in-review');
  } finally { p.done(); }
});

test('hand-off depth 2: a live mark of another task counts (refused, naming it); a dead one does not', () => {
  for (const [what, key] of [['new shape', 'area-handoff:kernel:T-003'], ['old shape', 'area-handoff:kernel']]) {
    const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' }),
      row('T-003', 'kernel', 'in-progress', { owner: 'dev5' })], { depth: { kernel: 2 } });
    try {
      p.mark(key, 'T-003', process.pid); // the test runner: alive
      branchWork(p, p.wc, 'T-001');
      const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
      assert.notEqual(r.status, 0, `${what}: ${r.out}`); assert.match(r.out, /T-003/, `${what}: names the task handing off now`);
      noTrace(p, 'T-001', 'in-progress');
    } finally { p.done(); }
  }
  const q = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' }),
    row('T-003', 'kernel', 'in-progress', { owner: 'dev5' })], { depth: { kernel: 2 } });
  try {
    const dead = spawnSync('true').pid; // ended and reaped
    q.mark('area-handoff:kernel:T-003', 'T-003', dead);
    branchWork(q, q.wc, 'T-001');
    const r = q.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(r.status, 0, `dead mark lapses: ${r.out}`); assert.equal(q.status('T-001'), 'in-review');
  } finally { q.done(); }
});

test('hand-off depth 2: a lease-expired mark of another task (holder alive) does not count', () => {
  const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' }),
    row('T-003', 'kernel', 'in-progress', { owner: 'dev5' })], { depth: { kernel: 2 } });
  try {
    p.mark('area-handoff:kernel:T-003', 'T-003', process.pid, -60000); // alive holder, lease ran out a minute ago
    branchWork(p, p.wc, 'T-001');
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(r.status, 0, `expired mark lapses: ${r.out}`); assert.equal(p.status('T-001'), 'in-review');
  } finally { p.done(); }
});

test('hand-off depth 2: the task\'s own stale mark (live holder, either key shape) is not counted against it', () => {
  for (const [what, key] of [['new shape', 'area-handoff:kernel:T-001'], ['old shape', 'area-handoff:kernel']]) {
    const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' })], { depth: { kernel: 2 } });
    try {
      p.mark(key, 'T-001', process.pid); // left by an earlier hand-off of T-001 in a process still alive
      branchWork(p, p.wc, 'T-001');
      const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
      assert.equal(r.status, 0, `${what}: ${r.out}`); assert.equal(p.status('T-001'), 'in-review', what);
    } finally { p.done(); }
  }
});

test('hand-off depth 2: two processes racing for the last place, exactly one proceeds; the other names it', async () => {
  const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-progress', { owner: 'dev3', reviewer: 'dev4' }),
    row('T-003', 'kernel', 'in-review', { owner: 'dev5', reviewer: 'dev6' })],
  { depth: { kernel: 2 }, copies: ['wcx', 'wcy'], cfg: { commands: { install: '', handoff: 'sleep 2', gate: 'true', nightly: 'true' } } });
  try {
    branchWork(p, p.wcs.wcx, 'T-001'); branchWork(p, p.wcs.wcy, 'T-002');
    const [a, b] = await Promise.all([p.teamAsync('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1'), p.teamAsync('handoff', 'T-002', '--wc', 'wcy', '--by', 'dev3')]);
    const ok = [a, b].filter((r) => r.status === 0);
    assert.equal(ok.length, 1, `exactly one proceeds:\n--- T-001\n${a.out}\n--- T-002\n${b.out}`);
    const [won, lost] = a.status === 0 ? ['T-001', 'T-002'] : ['T-002', 'T-001'];
    assert.equal(p.status(won), 'in-review'); assert.equal(p.status(lost), 'in-progress');
    assert.match((a.status === 0 ? b : a).out, new RegExp(won), 'the refusal names the task that went first');
  } finally { p.done(); }
});

test('hand-off depth 3: two hand-offs of the area at once both proceed (per-task marks)', async () => {
  const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-progress', { owner: 'dev3', reviewer: 'dev4' })],
    { depth: { kernel: 3 }, copies: ['wcx', 'wcy'], cfg: { commands: { install: '', handoff: 'sleep 2', gate: 'true', nightly: 'true' } } });
  try {
    branchWork(p, p.wcs.wcx, 'T-001'); branchWork(p, p.wcs.wcy, 'T-002');
    const [a, b] = await Promise.all([p.teamAsync('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1'), p.teamAsync('handoff', 'T-002', '--wc', 'wcy', '--by', 'dev3')]);
    assert.equal(a.status, 0, a.out); assert.equal(b.status, 0, b.out);
    assert.equal(p.status('T-001'), 'in-review'); assert.equal(p.status('T-002'), 'in-review');
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(p.tmp, 'store', 'state.json'), 'utf8')).locks).filter((k) => k.startsWith('area-handoff')), [], 'marks released');
  } finally { p.done(); }
});

test('hand-off depth 3: a base lacking the area\'s last landing is still refused ("merge main")', () => {
  const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'approved', { owner: 'dev3', reviewer: 'dev4' })], { depth: { kernel: 3 }, copies: ['wcx', 'wcy'] });
  try {
    branchWork(p, p.wcs.wcx, 'T-001');
    ready(p, p.wcs.wcy, 'T-002');
    assert.match(p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4').out, /LANDED T-002/);
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /merge main/i);
    noTrace(p, 'T-001', 'in-progress');
  } finally { p.done(); }
});

// The Done metric (D-086 item 4): every area-full refusal is a log row; `metrics` prints refusals per day.
function refusalsShown(out) {
  const lines = out.split('\n'); const head = lines.find((l) => l.startsWith('| ') && /area-full/i.test(l));
  if (head) { // a table column: sum it over the day rows
    const i = head.split('|').map((c) => c.trim()).findIndex((c) => /area-full/i.test(c));
    return lines.filter((l) => l.startsWith('| ') && l !== head && !/^\|[-| ]+\|$/.test(l)).map((l) => Number(l.split('|').map((c) => c.trim())[i]) || 0).reduce((a, x) => a + x, 0);
  }
  const l = lines.find((x) => /area-full/i.test(x)); return l ? Number(/(\d+)\s*$/.exec(l)?.[1] ?? /:\s*(\d+)/.exec(l)?.[1]) : null;
}
test('metrics: two area-full refusals are logged (task, area) and counted for today', () => {
  const p = project([row('T-001', 'kernel', 'in-progress'), row('T-002', 'kernel', 'in-review', { owner: 'dev3', reviewer: 'dev4' }),
    row('T-004', 'kernel', 'in-progress', { owner: 'dev5' })], { copies: ['wcx', 'wcy'] });
  try {
    branchWork(p, p.wcs.wcx, 'T-001'); branchWork(p, p.wcs.wcy, 'T-004');
    assert.notEqual(p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1').status, 0);
    assert.notEqual(p.team('handoff', 'T-004', '--wc', 'wcy', '--by', 'dev5').status, 0);
    for (const id of ['T-001', 'T-004']) assert.ok(p.allLogRows().some((r) => r.task === id && r.area === 'kernel'), `a log row for the ${id} refusal`);
    const m = p.team('metrics', '--days', '1'); assert.equal(m.status, 0, m.out);
    assert.equal(refusalsShown(m.stdout), 2, `area-full refusals today:\n${m.stdout}`);
  } finally { p.done(); }
});

// ================================================================ 3. landing: overlap, land order, status after a refusal

test('land: A and B share a file; A lands → B refused exit 11 naming the file and A, changes-requested, copy restored, row logged; retry refused; after merge + new hand-off + approval B lands', () => {
  const p = project([row('T-001', 'kernel', 'approved'), row('T-002', 'kernel', 'approved', { owner: 'dev3', reviewer: 'dev4' })], { depth: { kernel: 3 }, copies: ['wcx', 'wcy'] });
  try {
    const shared = 'crates/acme-kernel/src/shared.rs';
    ready(p, p.wcs.wcx, 'T-001', { [shared]: edit(0, 'A') });
    ready(p, p.wcs.wcy, 'T-002', { [shared]: edit(9, 'B') }); // merges cleanly with A: only the overlap rule refuses
    assert.match(p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2').out, /LANDED T-001/);
    const main = p.mainSha();
    const r = p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4'); // wcy has not fetched since A landed
    assert.equal(r.status, 11, r.out); assert.doesNotMatch(r.out, /LANDED/);
    assert.match(r.out, /shared\.rs/, 'names the file'); assert.match(r.out, /T-001/, 'names the landing that brought it');
    assert.equal(p.mainSha(), main, 'main untouched');
    assert.equal(p.status('T-002'), 'changes-requested', 'frees the queue place');
    assert.match(p.note('T-002'), /changes-requested/, 'a note line');
    copyRestored(p.wcs.wcy, 'T-002');
    const rows = p.readLog('landings').filter((x) => x.task === 'T-002');
    assert.equal(rows.length, 1); assert.equal(rows[0].ok, false);
    const again = p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4');
    assert.notEqual(again.status, 0); assert.doesNotMatch(again.out, /LANDED/);
    // the author merges main and hands off again; the reviewer approves the merge diff; it lands
    gitIn(p.wcs.wcy, 'fetch', '-q', 'origin'); assert.equal(gitIn(p.wcs.wcy, 'merge', '-q', '--no-edit', 'origin/main').status, 0);
    const h = p.team('handoff', 'T-002', '--wc', 'wcy', '--by', 'dev3'); assert.equal(h.status, 0, h.out);
    assert.equal(p.status('T-002'), 'in-review');
    p.team('task', 'set', 'T-002', 'status=approved', '--by', 'dev4');
    const l = p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4');
    assert.match(l.out, /LANDED T-002/, l.out);
    assert.equal(p.mainFile(shared), text(['A', ...LINES.slice(1, 9), 'B']));
  } finally { p.done(); }
});

test('land: no common file → B lands and the gate ran on the merged head', () => {
  const p = project([row('T-001', 'kernel', 'approved'), row('T-002', 'kernel', 'approved', { owner: 'dev3', reviewer: 'dev4' })],
    { depth: { kernel: 3 }, copies: ['wcx', 'wcy'], cfg: { commands: { install: '', handoff: 'true', gate: 'test -f crates/acme-kernel/src/T-001.rs', nightly: 'true' } } });
  try {
    ready(p, p.wcs.wcx, 'T-001'); ready(p, p.wcs.wcy, 'T-002');
    assert.match(p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2').out, /LANDED T-001/);
    const r = p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4');
    assert.equal(r.status, 0, r.out); assert.match(r.out, /LANDED T-002/);
    assert.equal(p.status('T-002'), 'merged');
  } finally { p.done(); }
});

test('land: overlap only in the root Cargo.lock passes; a nested Cargo.lock is not left out', () => {
  const extra = { paths: 'Cargo.lock,crates/acme-kernel/Cargo.lock' };
  const p = project([row('T-001', 'kernel', 'approved', extra), row('T-002', 'kernel', 'approved', { owner: 'dev3', reviewer: 'dev4', ...extra })], { copies: ['wcx', 'wcy'] });
  try {
    ready(p, p.wcs.wcx, 'T-001', { 'Cargo.lock': edit(0, 'A'), 'crates/acme-kernel/src/T-001.rs': 'a\n' });
    ready(p, p.wcs.wcy, 'T-002', { 'Cargo.lock': edit(9, 'B'), 'crates/acme-kernel/src/T-002.rs': 'b\n' });
    assert.match(p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2').out, /LANDED T-001/);
    const r = p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4');
    assert.equal(r.status, 0, r.out); assert.match(r.out, /LANDED T-002/);
  } finally { p.done(); }
  const q = project([row('T-001', 'kernel', 'approved', extra), row('T-002', 'kernel', 'approved', { owner: 'dev3', reviewer: 'dev4', ...extra })], { copies: ['wcx', 'wcy'] });
  try {
    const nested = 'crates/acme-kernel/Cargo.lock';
    ready(q, q.wcs.wcx, 'T-001', { [nested]: edit(0, 'A') }); ready(q, q.wcs.wcy, 'T-002', { [nested]: edit(9, 'B') });
    assert.match(q.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2').out, /LANDED T-001/);
    const r = q.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4');
    assert.equal(r.status, 11, r.out); assert.match(r.out, /crates\/acme-kernel\/Cargo\.lock/);
  } finally { q.done(); }
});

test('land: a rename on one side is an overlap (--no-renames): refused exit 11', () => {
  const p = project([row('T-001', 'kernel', 'approved'), row('T-002', 'kernel', 'approved', { owner: 'dev3', reviewer: 'dev4' })], { copies: ['wcx', 'wcy'] });
  try {
    const shared = 'crates/acme-kernel/src/shared.rs';
    gitIn(p.wcs.wcx, 'fetch', '-q', 'origin'); gitIn(p.wcs.wcx, 'checkout', '-q', '-b', 'T-001-x', 'origin/main');
    gitIn(p.wcs.wcx, 'mv', shared, 'crates/acme-kernel/src/moved.rs'); gitIn(p.wcs.wcx, 'commit', '-q', '-m', '[dev] T-001: rename');
    assert.equal(gitIn(p.wcs.wcx, 'push', '-q', '-u', 'origin', 'HEAD:refs/heads/T-001-x').status, 0);
    ready(p, p.wcs.wcy, 'T-002', { [shared]: edit(9, 'B') }); // git's rename detection would merge this into moved.rs
    assert.match(p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2').out, /LANDED T-001/);
    const r = p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4');
    assert.equal(r.status, 11, r.out); assert.match(r.out, /shared\.rs/);
    assert.equal(p.status('T-002'), 'changes-requested');
  } finally { p.done(); }
});

test('land: a merge conflict (root Cargo.lock, left out of the overlap) → exit 6, changes-requested, note line, copy restored', () => {
  const extra = { paths: 'Cargo.lock' };
  const p = project([row('T-001', 'kernel', 'approved', extra), row('T-002', 'kernel', 'approved', { owner: 'dev3', reviewer: 'dev4', ...extra })], { copies: ['wcx', 'wcy'] });
  try {
    ready(p, p.wcs.wcx, 'T-001', { 'Cargo.lock': edit(4, 'A') }); ready(p, p.wcs.wcy, 'T-002', { 'Cargo.lock': edit(4, 'B') });
    assert.match(p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2').out, /LANDED T-001/);
    const r = p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4');
    assert.equal(r.status, 6, r.out); assert.match(r.out, /conflict/i);
    assert.equal(p.status('T-002'), 'changes-requested');
    assert.match(p.note('T-002'), /changes-requested/);
    copyRestored(p.wcs.wcy, 'T-002');
  } finally { p.done(); }
});

test('land order: deps unsettled → exit 12 (row stays approved); deps landed (live or archived) or settled without a landing → lands; paused dep blocks; unknown deps id → refused', () => {
  const cases = [
    ['unlanded', [row('T-009', 'doc', 'approved', { owner: 'dev3', reviewer: 'dev4' })], 'T-009', 12],
    ['landed live', [row('T-009', 'doc', 'merged', { owner: 'dev3', reviewer: 'dev4', landed: '2026-12-07 10:00' })], 'T-009', 0],
    ['landed archived', [], 'T-008', 0],
    ['unknown id', [], 'T-077', 'refused'],
    // D-086 A1: settled = landed, or status merged/qa-passed/accepted/done (a row closed without a landing, as T-292)
    ['done, never landed', [row('T-009', 'doc', 'done', { owner: 'dev3', reviewer: 'dev4' })], 'T-009', 0],
    ['merged, no landed field', [row('T-009', 'doc', 'merged', { owner: 'dev3', reviewer: 'dev4' })], 'T-009', 0],
    ['paused, even if landed', [row('T-009', 'doc', 'paused', { owner: 'dev3', reviewer: 'dev4', landed: '2026-12-07 10:00' })], 'T-009', 12],
    ['changes-requested', [row('T-009', 'doc', 'changes-requested', { owner: 'dev3', reviewer: 'dev4' })], 'T-009', 12],
    ['one of two unlanded', [row('T-009', 'doc', 'merged', { owner: 'dev3', reviewer: 'dev4', landed: '2026-12-07 10:00' }), row('T-010', 'doc', 'in-review', { owner: 'dev3', reviewer: 'dev4' })], 'T-009,T-010', 12],
  ];
  for (const [what, others, deps, want] of cases) {
    const p = project([row('T-001', 'kernel', 'approved', { deps }), ...others]);
    try {
      fs.mkdirSync(path.join(p.tmp, 'archive'), { recursive: true });
      fs.writeFileSync(path.join(p.tmp, 'archive', 'tasks.jsonl'), JSON.stringify({ id: 'T-008', title: 'old', area: 'doc', tier: 1, kind: 'product', status: 'done', landed: '2026-12-01 10:00' }) + '\n');
      ready(p, p.wc, 'T-001');
      const main = p.mainSha();
      const r = p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2');
      if (want === 0) { assert.equal(r.status, 0, `${what}: ${r.out}`); assert.match(r.out, /LANDED T-001/, what); continue; }
      if (want === 12) assert.equal(r.status, 12, `${what}: ${r.out}`); else assert.notEqual(r.status, 0, `${what}: ${r.out}`);
      assert.doesNotMatch(r.out, /LANDED/, what); assert.equal(p.mainSha(), main, `${what}: main untouched`);
      assert.match(r.out, new RegExp(what === 'one of two unlanded' ? 'T-010' : deps), `${what}: names the dependency`);
      assert.equal(p.status('T-001'), 'approved', `${what}: a land-order refusal does not send the row back`);
      copyRestored(p.wc, 'T-001');
    } finally { p.done(); }
  }
});

test('land: fetch fails → refused with the reason, copy on its branch, row still approved (never "no overlap, so fine")', () => {
  const p = project([row('T-001', 'kernel', 'approved')]);
  try {
    ready(p, p.wc, 'T-001');
    fs.renameSync(path.join(p.tmp, 'remote.git'), path.join(p.tmp, 'remote-gone.git'));
    const r = p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2');
    assert.notEqual(r.status, 0, r.out); assert.doesNotMatch(r.out, /LANDED/); assert.match(r.out, /fetch from origin failed/);
    assert.equal(p.status('T-001'), 'approved');
    assert.equal(gitIn(p.wc, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'T-001-x');
  } finally { p.done(); }
});

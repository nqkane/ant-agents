// T-184 (D-060): hand-off refuses a second task of an area between hand-off and landing, and a base that lacks the
// area's last landing; cost and metrics count one session window. Written before the build (test writer, D-060 A1),
// from D-060 and the CLI surface only: `team session start|end` (D-060 A: no mark exists today), `cost|metrics
// [--session prev] [--days N]`, `handoff`, `land`. Each test runs a copied tool on a throwaway project.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// The tool as it was before T-184 (last commit touching tools/): `--days N` output must stay byte-equal to it.
const BEFORE = 'e763726583bbd06c3f527e078134220661b92b3c';
const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const HOUR = 60 * 60_000;

// A project: tools + config + a task list, product remote (bare) with one commit, pool copies cloned from it.
function project(tasks = [], cfgPatch = {}, copies = ['wcx']) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't184-'));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 2, path: 'light', kind: 'product', status: 'in-progress', ...t })).join('\n') + '\n');
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', heavySlots: 2, pool: { ...cfg.pool, dir: 'pool', copies },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] } }, cfgPatch);
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  gitIn(seed, 'init', '-q', '-b', 'main');
  for (const f of ['crates/acme-kernel/src/lib.rs', 'crates/acme-doc/src/lib.rs']) { fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true }); fs.writeFileSync(path.join(seed, f), 'base\n'); }
  gitIn(seed, 'add', '.'); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wcs = Object.fromEntries(copies.map((c) => { const d = path.join(tmp, 'pool', c); gitIn(tmp, 'clone', '-q', 'remote.git', d); for (const [k, v] of Object.entries(ID)) gitIn(d, 'config', k, v); return [c, d]; }));
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100' };
  const run = (tool, ...a) => { const r = spawnSync(process.execPath, [tool, ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const team = (...a) => run(path.join(tmp, 'tools', 'team.mjs'), ...a);
  const teamAsync = (...a) => new Promise((res) => {
    const c = spawn(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, env });
    let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    c.on('close', (status) => res({ status, out }));
  });
  const status = (id) => /\[([a-z-]+)\]/.exec(team('task', 'show', id).stdout)?.[1];
  const commit = (cwd, files, msg) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); } gitIn(cwd, 'add', ...Object.keys(files)); gitIn(cwd, 'commit', '-q', '-m', msg); };
  const logDir = path.join(tmp, 'state', 'logs');
  const log = (name, rows) => { fs.mkdirSync(logDir, { recursive: true }); fs.appendFileSync(path.join(logDir, `${name}.jsonl`), rows.map((r) => JSON.stringify(r) + '\n').join('')); };
  const readLog = (name) => { const f = path.join(logDir, `${name}.jsonl`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  const note = (id) => { const f = path.join(tmp, 'tracking', 'notes', `${id}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  const remoteHas = (branch) => gitIn(tmp, '--git-dir', 'remote.git', 'rev-parse', '--verify', '-q', `refs/heads/${branch}`).status === 0;
  return { tmp, wcs, wc: wcs[copies[0]], env, run, team, teamAsync, status, commit, log, readLog, note, remoteHas, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

// A branch of the task in the copy, one commit in the area's folder.
const branchWork = (p, wc, id, dir = 'crates/acme-kernel') => {
  gitIn(wc, 'checkout', '-q', '-b', `${id}-x`, 'origin/main');
  p.commit(wc, { [`${dir}/src/${id}.rs`]: `${id}\n` }, `[dev] ${id}: work`);
};
// A refused hand-off leaves nothing behind: no push, no HANDOFF block, no status change, no check run (no slot).
const noTrace = (p, id, before) => {
  assert.equal(p.status(id), before, `${id} keeps its status`);
  assert.equal(p.remoteHas(`${id}-x`), false, 'no push of the branch');
  assert.doesNotMatch(p.note(id), /HANDOFF/, 'no HANDOFF block');
  assert.deepEqual(p.readLog('runs').filter((r) => r.task === id), [], 'no check run, so no slot taken');
};

// ---------------------------------------------------------------- B.1 one task of an area between hand-off and landing

for (const st of ['in-review', 'approved']) {
  test(`hand-off: refused while another task of the area is ${st}, naming it and its reviewer; nothing left behind`, () => {
    const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
      { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: st }]);
    try {
      branchWork(p, p.wc, 'T-001');
      const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
      assert.notEqual(r.status, 0, r.out);
      assert.match(r.out, /T-002/); assert.match(r.out, /dev4/, 'names the reviewer');
      noTrace(p, 'T-001', 'in-progress');
    } finally { p.done(); }
  });
}

test('hand-off: passes when the other task of the area is in-progress or paused, of another area, or is the task itself', () => {
  const cases = [
    ['other in-progress', [{ id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'in-progress' }]],
    ['other paused', [{ id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'paused' }]],
    ['other changes-requested', [{ id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'changes-requested' }]],
    ['other area in review', [{ id: 'T-002', title: 'b', area: 'doc', owner: 'dev3', reviewer: 'dev4', status: 'in-review' }]],
  ];
  for (const [what, others] of cases) {
    const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }, ...others]);
    try {
      branchWork(p, p.wc, 'T-001');
      const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
      assert.equal(r.status, 0, `${what}: ${r.out}`); assert.equal(p.status('T-001'), 'in-review', what);
    } finally { p.done(); }
  }
  // the task itself: a second hand-off (in review, or after changes-requested) is not refused by its own row
  for (const own of ['in-review', 'changes-requested']) {
    const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2', status: own }]);
    try {
      branchWork(p, p.wc, 'T-001');
      const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
      assert.equal(r.status, 0, `own ${own}: ${r.out}`); assert.equal(p.status('T-001'), 'in-review');
    } finally { p.done(); }
  }
});

test('hand-off: a task without an area is never refused by the area rules', () => {
  const p = project([{ id: 'T-001', title: 'a', kind: 'improvement', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'in-review' }]);
  try {
    branchWork(p, p.wc, 'T-001');
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(r.status, 0, r.out); assert.equal(p.status('T-001'), 'in-review');
  } finally { p.done(); }
});

test('hand-off: two hand-offs of one area at once, exactly one proceeds; the other names it', async () => {
  const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4' }],
  { commands: { install: '', handoff: 'sleep 2', gate: 'true', nightly: 'true' } }, ['wcx', 'wcy']);
  try {
    branchWork(p, p.wcs.wcx, 'T-001'); branchWork(p, p.wcs.wcy, 'T-002');
    const [a, b] = await Promise.all([p.teamAsync('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1'),
      p.teamAsync('handoff', 'T-002', '--wc', 'wcy', '--by', 'dev3')]);
    const ok = [a, b].filter((r) => r.status === 0);
    assert.equal(ok.length, 1, `exactly one proceeds:\n--- T-001\n${a.out}\n--- T-002\n${b.out}`);
    const [won, lost] = a.status === 0 ? ['T-001', 'T-002'] : ['T-002', 'T-001'];
    assert.equal(p.status(won), 'in-review');
    assert.equal(p.status(lost), 'in-progress');
    assert.match((a.status === 0 ? b : a).out, new RegExp(won), 'the refusal names the task that went first');
    assert.doesNotMatch(p.note(lost), /HANDOFF/, 'the refused one wrote no block');
  } finally { p.done(); }
});

// ---------------------------------------------------------------- B.2 the base holds the area's last landing

test('hand-off: refused on a base one landing of its area behind ("merge main"); passes after merging main; the landing log records area and sha', () => {
  const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'approved' }], {}, ['wcx', 'wcy']);
  try {
    branchWork(p, p.wcs.wcx, 'T-001');
    branchWork(p, p.wcs.wcy, 'T-002'); gitIn(p.wcs.wcy, 'push', '-q', '-u', 'origin', 'HEAD:refs/heads/T-002-x');
    const land = p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4');
    assert.match(land.out, /LANDED T-002/, land.out); assert.equal(p.status('T-002'), 'merged');
    const mainSha = gitIn(p.tmp, '--git-dir', 'remote.git', 'rev-parse', 'refs/heads/main').stdout.trim();
    const row = p.readLog('landings').filter((r) => r.ok).at(-1);
    assert.equal(row.task, 'T-002'); assert.equal(row.area, 'kernel', 'landing row carries the area');
    assert.ok(row.sha && mainSha.startsWith(row.sha.slice(0, 7)) && row.sha.length >= 7, `landing row carries the merged sha (${row.sha} vs ${mainSha})`);

    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /merge main/i);
    noTrace(p, 'T-001', 'in-progress');

    gitIn(p.wcs.wcx, 'fetch', '-q', 'origin'); assert.equal(gitIn(p.wcs.wcx, 'merge', '-q', '--no-edit', 'origin/main').status, 0);
    const ok = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(ok.status, 0, ok.out); assert.equal(p.status('T-001'), 'in-review');
  } finally { p.done(); }
});

test('hand-off: a landing of another area missing from the base does not refuse; no landing yet passes', () => {
  const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-003', title: 'c', area: 'doc', owner: 'dev3', reviewer: 'dev4', status: 'approved' }], {}, ['wcx', 'wcy']);
  try {
    branchWork(p, p.wcs.wcx, 'T-001');
    branchWork(p, p.wcs.wcy, 'T-003', 'crates/acme-doc'); gitIn(p.wcs.wcy, 'push', '-q', '-u', 'origin', 'HEAD:refs/heads/T-003-x');
    assert.match(p.team('land', 'T-003', '--wc', 'wcy', '--by', 'dev4').out, /LANDED T-003/);
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(r.status, 0, r.out); assert.equal(p.status('T-001'), 'in-review');
  } finally { p.done(); }
});

// Older landing rows have no area and no sha: the first-parent "Land T-NNN:" commit of the area's newest landed task.
function oldStyleLanding(p) {
  const other = path.join(p.tmp, 'other'); gitIn(p.tmp, 'clone', '-q', 'remote.git', other);
  gitIn(other, 'checkout', '-q', '-b', 'T-002-x'); p.commit(other, { 'crates/acme-kernel/src/T-002.rs': 'x\n' }, 'b');
  gitIn(other, 'checkout', '-q', 'main'); gitIn(other, 'merge', '-q', '--no-ff', '-m', 'Land T-002: b [t1]', 'T-002-x');
  assert.equal(gitIn(other, 'push', '-q', 'origin', 'HEAD:main').status, 0);
  p.log('landings', [{ at: Date.now(), task: 'T-002', ok: true, gateMs: 1, waitMs: 1 }]);
  return other;
}

test('hand-off: a landing row without area/sha falls back to the "Land T-NNN:" commit of the area\'s newest landed task', () => {
  const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'merged', landed: '2026-12-07 10:00' }]);
  try {
    branchWork(p, p.wc, 'T-001'); oldStyleLanding(p);
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /merge main/i);
    noTrace(p, 'T-001', 'in-progress');
    gitIn(p.wc, 'fetch', '-q', 'origin'); gitIn(p.wc, 'merge', '-q', '--no-edit', 'origin/main');
    assert.equal(p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1').status, 0);
  } finally { p.done(); }
});

test('hand-off: fetch fails with a landing in the area: refused with the reason, never passed unjudged', () => {
  const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'merged', landed: '2026-12-07 10:00' }]);
  try {
    branchWork(p, p.wc, 'T-001'); oldStyleLanding(p);
    fs.renameSync(path.join(p.tmp, 'remote.git'), path.join(p.tmp, 'remote-gone.git'));
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /fetch|remote|origin/i, 'says why');
    assert.equal(p.status('T-001'), 'in-progress'); assert.doesNotMatch(p.note('T-001'), /HANDOFF/);
    assert.deepEqual(p.readLog('runs').filter((x) => x.task === 'T-001'), []);
  } finally { p.done(); }
});

// ---------------------------------------------------------------- A. one session window

const agentRow = (at, tokens, role = 'developer', task = 'T-001') => ({ at, name: 'd', role, task, model: 'opus', ms: 1000, tokens });
// metrics: sum one column of the table over its rows (the window may span one or more day rows)
function column(md, name) {
  const lines = md.split('\n').filter((l) => l.startsWith('| '));
  const head = lines[0].split('|').map((c) => c.trim()); const i = head.indexOf(name); assert.ok(i > 0, `column ${name}`);
  return lines.slice(1).map((l) => l.split('|').map((c) => c.trim())[i]).filter((c) => c && !/^-+$/.test(c));
}

test('window: no session start mark = an error line for cost and metrics, never a silent fall back to days', () => {
  const p = project();
  try {
    p.log('agents', [agentRow(Date.now() - HOUR, 1000)]);
    for (const cmd of ['cost', 'metrics']) {
      const r = p.team(cmd);
      assert.notEqual(r.status, 0, `${cmd}: ${r.out}`); assert.match(r.out, /session/i, cmd);
      assert.doesNotMatch(r.out, /agent runs|\| Day \|/, `${cmd} printed numbers anyway`);
    }
  } finally { p.done(); }
});

test('window: cost and metrics count from the start mark; runs, landings and checks before it are out; every number in the same window', () => {
  const p = project();
  try {
    const old = Date.now() - 2 * HOUR;
    p.log('agents', [agentRow(old, undefined, 'qa'), agentRow(old, 9000)]);
    p.log('landings', [{ at: old, task: 'T-008', ok: true }, { at: old, task: 'T-009', ok: false, reason: 'x' }]);
    p.log('runs', [{ at: old, kind: 'handoff', task: 'T-008', holder: 'd', ms: 1, pass: false }]);
    assert.equal(p.team('session', 'start').status, 0);
    const now = Date.now() + 5;
    p.log('agents', [agentRow(now, 1000)]);
    p.log('landings', [{ at: now, task: 'T-001', ok: true }, { at: now, task: 'T-002', ok: false, reason: 'y' }, { at: now, task: 'T-003', ok: false, reason: 'z' }]);
    p.log('runs', [{ at: now, kind: 'handoff', task: 'T-001', holder: 'd', ms: 1, pass: true }]);

    const c = p.team('cost'); assert.equal(c.status, 0, c.out);
    // the uncounted share uses the session too: the old run without a count would make it 1 = 50%
    assert.match(c.stdout, /1 agent runs \(0 without a token count = 0%\) · 1k tokens · 1 landings · 1k per landing/);
    assert.doesNotMatch(c.stdout, /qa|9k|10k/, 'runs before the mark are out');

    const m = p.team('metrics'); assert.equal(m.status, 0, m.out);
    assert.equal(column(m.stdout, 'Failed landings').reduce((a, x) => a + Number(x), 0), 2, 'failed landings in the window only');
    // the leading counts only: T-370 (D-091 c) adds the cause split after them
    const rc = column(m.stdout, 'Red checks/runs').map((x) => /^(\d+)\/(\d+)/.exec(x).slice(1).map(Number)).reduce((a, [r, n]) => [a[0] + r, a[1] + n], [0, 0]);
    assert.deepEqual(rc, [0, 1], 'checks in the window only');
  } finally { p.done(); }
});

test('window: --session prev is the previous session only; the default is the current one', () => {
  const p = project();
  try {
    p.team('session', 'start'); p.log('agents', [agentRow(Date.now() + 5, 2000)]);
    spawnSync('sleep', ['0.05']);
    p.team('session', 'end'); spawnSync('sleep', ['0.05']);
    p.team('session', 'start'); p.log('agents', [agentRow(Date.now() + 5, 5000)]);
    assert.match(p.team('cost').stdout, /1 agent runs \(0 without a token count = 0%\) · 5k tokens/);
    assert.match(p.team('cost', '--session', 'prev').stdout, /1 agent runs \(0 without a token count = 0%\) · 2k tokens/);
  } finally { p.done(); }
});


// ---------------------------------------------------------------- T-225 (D-074 R1): T-184 review gaps (dev4's probe adopted)
// Each test goes red under one of the four mutations that survived the T-184 review: newest landing row → oldest,
// fallback newest task → oldest, merge-base error passes, first-pass window ignored.

test('hand-off: two landings in the area, base holds the older only → refused naming the newer (landing rows)', () => {
  const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'approved' },
    { id: 'T-003', title: 'c', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'approved' }], {}, ['wcx', 'wcy']);
  try {
    branchWork(p, p.wcs.wcy, 'T-002'); gitIn(p.wcs.wcy, 'push', '-q', '-u', 'origin', 'HEAD:refs/heads/T-002-x');
    assert.match(p.team('land', 'T-002', '--wc', 'wcy', '--by', 'dev4').out, /LANDED T-002/);
    gitIn(p.wcs.wcx, 'fetch', '-q', 'origin'); branchWork(p, p.wcs.wcx, 'T-001'); // base = main with T-002
    gitIn(p.wcs.wcy, 'fetch', '-q', 'origin'); branchWork(p, p.wcs.wcy, 'T-003'); gitIn(p.wcs.wcy, 'push', '-q', '-u', 'origin', 'HEAD:refs/heads/T-003-x');
    const l3 = p.team('land', 'T-003', '--wc', 'wcy', '--by', 'dev4'); assert.match(l3.out, /LANDED T-003/, l3.out);
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /T-003/); assert.match(r.out, /merge main/i);
    noTrace(p, 'T-001', 'in-progress');
  } finally { p.done(); }
});

test('hand-off: fallback with two landed tasks of the area, base holds the older only → refused naming the newer', () => {
  // T-003 listed first: the newest by `landed` decides, not the row order
  const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-003', title: 'c', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'merged', landed: '2026-12-07 11:00' },
    { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'merged', landed: '2026-12-07 10:00' }]);
  try {
    const other = oldStyleLanding(p); // T-002: "Land T-002:" on main, a row without area/sha
    gitIn(p.wc, 'fetch', '-q', 'origin'); branchWork(p, p.wc, 'T-001'); // base holds T-002
    gitIn(other, 'checkout', '-q', '-b', 'T-003-x'); p.commit(other, { 'crates/acme-kernel/src/T-003.rs': 'y\n' }, 'c');
    gitIn(other, 'checkout', '-q', 'main'); gitIn(other, 'merge', '-q', '--no-ff', '-m', 'Land T-003: c [t1]', 'T-003-x');
    assert.equal(gitIn(other, 'push', '-q', 'origin', 'HEAD:main').status, 0);
    p.log('landings', [{ at: Date.now(), task: 'T-003', ok: true, gateMs: 1, waitMs: 1 }]);
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /T-003/); assert.match(r.out, /merge main/i);
    noTrace(p, 'T-001', 'in-progress');
  } finally { p.done(); }
});

test('hand-off: git merge-base cannot judge the landing sha (exit 128) → refused, never passed', () => {
  const p = project([{ id: 'T-001', title: 'a', area: 'kernel', owner: 'dev1', reviewer: 'dev2' },
    { id: 'T-002', title: 'b', area: 'kernel', owner: 'dev3', reviewer: 'dev4', status: 'merged', landed: '2026-12-07 10:00' }]);
  try {
    branchWork(p, p.wc, 'T-001');
    p.log('landings', [{ at: Date.now(), task: 'T-002', ok: true, area: 'kernel', sha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' }]);
    assert.equal(spawnSync('git', ['merge-base', '--is-ancestor', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', 'HEAD'], { cwd: p.wc }).status, 128, 'fixture: git exits 128');
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /T-002/);
    noTrace(p, 'T-001', 'in-progress');
  } finally { p.done(); }
});

test('window: first-pass rejection counts tasks first reviewed in the session; an older first review stays out', () => {
  const p = project();
  try {
    const st = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
    const review = (at, by, result) => `### ${st(at)} · ${by} · REVIEW\nResult: ${result}\nran: x\n`;
    const notes = path.join(p.tmp, 'tracking', 'notes'); fs.mkdirSync(notes, { recursive: true });
    const old = Date.now() - 48 * HOUR; const later = Date.now() + 3 * 60_000;
    assert.equal(p.team('session', 'start').status, 0);
    fs.writeFileSync(path.join(notes, 'T-001.md'), `# T-001\n\n${review(later, 'dev2', 'approved')}`);
    fs.writeFileSync(path.join(notes, 'T-002.md'), `# T-002\n\n${review(old, 'dev2', 'changes-requested')}\n${review(later, 'dev2', 'approved')}`);
    const m = p.team('metrics'); assert.equal(m.status, 0, m.out);
    assert.match(m.stdout, /First-pass rejection \([^)]*\): 0\/1 = 0%/, m.stdout);
  } finally { p.done(); }
});

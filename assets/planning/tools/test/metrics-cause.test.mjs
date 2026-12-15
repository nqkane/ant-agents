// T-370 (D-091 c): red checks split by cause. Written before the build by the test writer (D-017 A4, D-085), from
// D-091's decision and test strategy and the CLI surface only (`handoff`, `land`, `metrics`, `session start`).
// Hermetic (D-089): fixturePlan + a throwaway product remote and pool copy; each check command is canned output.
//   - Every red `runs` row gets `cause`, first match wins: flake (a knownFlakeSignatures hit, retried or not),
//     environment (an envFailureSignatures hit; config starts with three), merged-main (a landing gate red whose branch
//     head had a green hand-off), else change. No signature = change. Green rows get no cause.
//   - `runs` rows gain `head`; gate rows also `main`.
//   - `team metrics` shows the Red checks/runs cell as `7/66 (change 5 · other 2: flake 0, environment 1, merged-main 1)`;
//     red rows without a cause count as `unsplit`. One more line: waivers set / refused / cleared in the window.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   M1 A hand-off run's `head` is the task branch head it checked (git rev-parse HEAD in the copy before the check).
//   M2 `unsplit N` appears inside the same cell after the split, only when N > 0 (exact place inside the parentheses
//      free); a window with reds that all have a cause shows exactly the design's form.
//   M3 The waivers line names the three counts with the words "set", "refused", "cleared" (order and wording around
//      them free); it counts the waivers log rows in the window: {refused:true} = refused, {clear:true} = cleared,
//      any other row = set.
//   M4 (D-091 A1) `--days N` keeps the old plain `r/n` cell and gets no waivers line; the T-184 byte-equal test stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixturePlan } from './helpers/plan.mjs';

const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const FLAKE = 'FIXTURE-FLAKE-SIG';

function project(tasks = [], cfgPatch = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't370m-')));
  fixturePlan(tmp);
  const cfgFile = path.join(tmp, 'config', 'team.json'); const base = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const setCfg = (patch) => {
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    Object.assign(cfg, patch, { commands: { ...cfg.commands, ...(patch.commands || {}) } });
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  };
  fs.writeFileSync(cfgFile, JSON.stringify({ ...base, developers: 4, remote: 'remote.git', heavySlots: 2, pool: { ...base.pool, dir: 'pool', copies: ['wcx'] },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] },
    knownFlakeSignatures: [FLAKE], flakeRetriesPerDay: 2 }));
  setCfg(cfgPatch);
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 2, path: 'light', kind: 'product', status: 'in-progress', area: 'kernel', owner: 'dev1', reviewer: 'dev2', title: 'work', ...t })).join('\n') + '\n');
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(path.join(seed, 'crates', 'acme-kernel', 'src'), { recursive: true });
  gitIn(seed, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(seed, 'crates', 'acme-kernel', 'src', 'lib.rs'), 'base\n');
  gitIn(seed, 'add', '.'); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wc = path.join(tmp, 'pool', 'wcx'); gitIn(tmp, 'clone', '-q', 'remote.git', wc); for (const [k, v] of Object.entries(ID)) gitIn(wc, 'config', k, v);
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'state', 'store'), TEAM_WAIT_POLL_MS: '100' };
  const team = (...a) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 120_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const logDir = path.join(tmp, 'state', 'logs');
  const log = (name, rows) => { fs.mkdirSync(logDir, { recursive: true }); fs.appendFileSync(path.join(logDir, `${name}.jsonl`), rows.map((r) => JSON.stringify(r) + '\n').join('')); };
  const readLog = (name) => { const f = path.join(logDir, `${name}.jsonl`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  const work = (id, n = 1) => { gitIn(wc, 'checkout', '-q', '-B', `${id}-x`, 'origin/main'); for (let i = 0; i < n; i++) { fs.writeFileSync(path.join(wc, 'crates', 'acme-kernel', 'src', `${id}-${i}.rs`), `${i}\n`); gitIn(wc, 'add', '.'); gitIn(wc, 'commit', '-q', '-m', `[dev1] ${id}: work ${i}`); } return gitIn(wc, 'rev-parse', 'HEAD').stdout.trim(); };
  const head = () => gitIn(wc, 'rev-parse', 'HEAD').stdout.trim();
  return { tmp, wc, team, setCfg, log, readLog, work, head, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}
const handoff = (p, id) => p.team('handoff', id, '--wc', 'wcx', '--by', 'dev1');
const runsOf = (p, id, kind) => p.readLog('runs').filter((r) => r.task === id && (!kind || r.kind === kind));

// ================================================================ cause on every red run row

test('cause: a hand-off red with no known signature = change; the row carries the head it checked (M1)', () => {
  const p = project([{ id: 'T-001' }], { commands: { handoff: 'echo "error[E0308]: mismatched types"; exit 1' } });
  try {
    const h = p.work('T-001'); const r = handoff(p, 'T-001'); assert.notEqual(r.status, 0, r.out);
    const rs = runsOf(p, 'T-001', 'handoff'); assert.equal(rs.length, 1, JSON.stringify(rs));
    assert.equal(rs[0].pass, false); assert.equal(rs[0].cause, 'change', 'no signature = change, never "other"');
    assert.equal(rs[0].head, h, 'head of the checked branch');
  } finally { p.done(); }
});

test('cause: a known flake signature = flake, retried or not (retries used up)', () => {
  for (const retries of [2, 0]) {
    const p = project([{ id: 'T-001' }], { flakeRetriesPerDay: retries, commands: { handoff: `echo "boom ${FLAKE} boom"; exit 1` } });
    try {
      p.work('T-001'); const r = handoff(p, 'T-001'); assert.notEqual(r.status, 0, r.out);
      const rs = runsOf(p, 'T-001', 'handoff').filter((x) => !x.pass); assert.equal(rs.length, 1, JSON.stringify(rs));
      assert.equal(rs[0].cause, 'flake', `retries ${retries}`);
      if (retries) assert.ok(rs[0].retry, 'the one logged retry still happens');
    } finally { p.done(); }
  }
});

test('cause: config holds envFailureSignatures starting with the three of D-091; each is environment', () => {
  const p0 = project();
  const list = JSON.parse(fs.readFileSync(path.join(p0.tmp, 'config', 'team.json'), 'utf8')).envFailureSignatures; p0.done();
  assert.ok(Array.isArray(list), 'config/team.json envFailureSignatures is a list');
  assert.deepEqual(list.slice(0, 3), ['No space left on device', 'Cannot allocate memory', 'signal: 9']);
  for (const sig of list.slice(0, 3)) {
    const p = project([{ id: 'T-001' }], { commands: { handoff: `echo 'cargo: ${sig} (os error 28)'; exit 1` } });
    try {
      p.work('T-001'); assert.notEqual(handoff(p, 'T-001').status, 0);
      const rs = runsOf(p, 'T-001', 'handoff'); assert.equal(rs.length, 1); assert.equal(rs[0].cause, 'environment', sig);
      assert.equal(rs[0].retry, undefined, 'an environment signature is no flake: no retry');
    } finally { p.done(); }
  }
});

test('cause: first match wins: flake before environment', () => {
  const p = project([{ id: 'T-001' }], { flakeRetriesPerDay: 0, commands: { handoff: `echo "No space left on device"; echo "${FLAKE}"; exit 1` } });
  try {
    p.work('T-001'); assert.notEqual(handoff(p, 'T-001').status, 0);
    assert.equal(runsOf(p, 'T-001', 'handoff')[0].cause, 'flake');
  } finally { p.done(); }
});

test('cause: green rows carry no cause', () => {
  const p = project([{ id: 'T-001' }]);
  try {
    p.work('T-001'); const r = handoff(p, 'T-001'); assert.equal(r.status, 0, r.out);
    const rs = runsOf(p, 'T-001', 'handoff'); assert.equal(rs.length, 1); assert.equal(rs[0].pass, true); assert.equal(rs[0].cause, undefined);
  } finally { p.done(); }
});

test('cause: landing gate red after a green hand-off of the same head = merged-main; the gate row has main', () => {
  const p = project([{ id: 'T-001' }]);
  try {
    const h = p.work('T-001'); const r = handoff(p, 'T-001'); assert.equal(r.status, 0, r.out);
    assert.equal(p.team('task', 'set', 'T-001', 'status=approved', '--by', 'dev2').status, 0);
    p.setCfg({ commands: { gate: 'echo "test merged::x ... FAILED"; exit 1' } });
    const l = p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2'); assert.notEqual(l.status, 0, l.out);
    const g = runsOf(p, 'T-001', 'gate'); assert.equal(g.length, 1, JSON.stringify(p.readLog('runs')));
    assert.equal(g[0].pass, false); assert.equal(g[0].cause, 'merged-main');
    assert.match(String(g[0].main), /^[0-9a-f]{40}$/, 'gate rows carry the main sha');
    assert.equal(runsOf(p, 'T-001', 'handoff')[0].head, h);
  } finally { p.done(); }
});

test('cause: landing gate red on a head that had no green hand-off = change (a later commit, or a red hand-off)', () => {
  const p = project([{ id: 'T-001' }]);
  try {
    p.work('T-001'); assert.equal(handoff(p, 'T-001').status, 0);
    assert.equal(p.team('task', 'set', 'T-001', 'status=approved', '--by', 'dev2').status, 0);
    fs.writeFileSync(path.join(p.wc, 'crates', 'acme-kernel', 'src', 'late.rs'), 'late\n'); gitIn(p.wc, 'add', '.'); gitIn(p.wc, 'commit', '-q', '-m', '[dev1] T-001: late');
    p.setCfg({ commands: { gate: 'echo "test x ... FAILED"; exit 1' } });
    assert.notEqual(p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2').status, 0);
    const g = runsOf(p, 'T-001', 'gate'); assert.equal(g.length, 1); assert.equal(g[0].cause, 'change', 'the landed head never passed a hand-off');
  } finally { p.done(); }
  // the only hand-off of the head was red: a landing gate red there is no merged-main either
  const q = project([{ id: 'T-002', status: 'approved' }]);
  try {
    const h = q.work('T-002');
    q.log('runs', [{ at: Date.now(), kind: 'handoff', task: 'T-002', holder: 'dev1', ms: 1, pass: false, head: h, cause: 'change' }]);
    q.setCfg({ commands: { gate: 'echo "test x ... FAILED"; exit 1' } });
    assert.notEqual(q.team('land', 'T-002', '--wc', 'wcx', '--by', 'dev2').status, 0);
    assert.equal(runsOf(q, 'T-002', 'gate')[0].cause, 'change');
  } finally { q.done(); }
});

test('cause: a landing gate red with an environment signature = environment, even after a green hand-off (first match wins)', () => {
  const p = project([{ id: 'T-001' }]);
  try {
    p.work('T-001'); assert.equal(handoff(p, 'T-001').status, 0);
    assert.equal(p.team('task', 'set', 'T-001', 'status=approved', '--by', 'dev2').status, 0);
    p.setCfg({ commands: { gate: 'echo "rustc: Cannot allocate memory"; exit 1' } });
    assert.notEqual(p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2').status, 0);
    assert.equal(runsOf(p, 'T-001', 'gate')[0].cause, 'environment');
  } finally { p.done(); }
});

// ================================================================ team metrics

const column = (md, name) => {
  const lines = md.split('\n').filter((l) => l.startsWith('| '));
  const head = lines[0].split('|').map((c) => c.trim()); const i = head.indexOf(name); assert.ok(i > 0, `column ${name}`);
  return lines.slice(1).map((l) => l.split('|').map((c) => c.trim())[i]).filter((c) => c && !/^-+$/.test(c));
};
const run = (at, pass, cause, extra = {}) => ({ at, kind: 'handoff', task: 'T-001', holder: 'd', ms: 1, pass, ...(cause ? { cause } : {}), ...extra });

test('metrics: Red checks/runs split by cause in the design\'s form; reds before the window are out', () => {
  const p = project();
  try {
    p.log('runs', [run(Date.now() - 3 * 3600_000, false, 'change'), run(Date.now() - 3 * 3600_000, false, 'flake')]);
    assert.equal(p.team('session', 'start').status, 0);
    const t = Date.now() + 5;
    p.log('runs', [run(t, false, 'change'), run(t, false, 'change'), run(t, false, 'change'), run(t, false, 'change'), run(t, false, 'change'),
      run(t, false, 'environment'), run(t, false, 'merged-main', { kind: 'gate' }), ...Array.from({ length: 59 }, () => run(t, true))]);
    const m = p.team('metrics'); assert.equal(m.status, 0, m.out);
    assert.deepEqual(column(m.stdout, 'Red checks/runs'), ['7/66 (change 5 · other 2: flake 0, environment 1, merged-main 1)']);
    assert.doesNotMatch(m.stdout, /unsplit/, 'no unsplit reds in this window: not shown (M2)');
  } finally { p.done(); }
});

test('metrics: a red row without a cause counts as unsplit, never guessed into a cause (M2)', () => {
  const p = project();
  try {
    assert.equal(p.team('session', 'start').status, 0);
    const t = Date.now() + 5;
    p.log('runs', [run(t, false, 'change'), run(t, false), run(t, false, undefined, { retry: FLAKE }), run(t, false, 'flake'), run(t, true)]);
    const m = p.team('metrics'); assert.equal(m.status, 0, m.out);
    const [cell] = column(m.stdout, 'Red checks/runs');
    assert.match(cell, /^4\/5 \(/);
    assert.match(cell, /change 1 · other 1: flake 1, environment 0, merged-main 0/, 'the two rows without cause are in no cause, the retried one not as flake');
    assert.match(cell, /unsplit 2/);
  } finally { p.done(); }
});

test('metrics: one line with waivers set / refused / cleared in the window (M3)', () => {
  const p = project();
  try {
    p.log('waivers', [{ at: Date.now() - 3 * 3600_000, task: 'T-009', tests: 'waived:D-001', by: 'coordinator' }, { at: Date.now() - 3 * 3600_000, task: 'T-009', refused: true }]);
    assert.equal(p.team('session', 'start').status, 0);
    const t = Date.now() + 5;
    p.log('waivers', [{ at: t, task: 'T-001', tests: 'waived:D-050', by: 'coordinator' }, { at: t, task: 'T-002', tests: 'waived:OD-031', by: 'coordinator' },
      { at: t, task: 'T-003', tests: 'waived:D-051', by: 'coordinator', refused: true }, { at: t, task: 'T-004', refused: true }, { at: t, task: 'T-005', refused: true },
      { at: t, task: 'T-001', clear: true, was: 'waived:D-050', why: 'x', by: 'coordinator' }]);
    const m = p.team('metrics'); assert.equal(m.status, 0, m.out);
    const ls = m.stdout.split('\n').filter((l) => /waiver/i.test(l) && !l.startsWith('|'));
    assert.equal(ls.length, 1, m.stdout);
    assert.match(ls[0], /\bset\b\D*2\b|\b2\b\D*\bset\b/, ls[0]); assert.match(ls[0], /refused\D*3\b|\b3\b\D*refused/, ls[0]); assert.match(ls[0], /cleared\D*1\b|\b1\b\D*cleared/, ls[0]);
  } finally { p.done(); }
});

test('metrics --days: the old plain r/n cell and no waivers line, with caused reds and waivers in the window (M4, D-091 A1)', () => {
  const p = project();
  try {
    assert.equal(p.team('session', 'start').status, 0); // a mark exists: --days ignores it
    const t = Date.now() + 5;
    p.log('runs', [run(t, false, 'change'), run(t, false, 'environment'), run(t, false, 'merged-main', { kind: 'gate' }), run(t, false), run(t, true)]);
    p.log('waivers', [{ at: t, task: 'T-001', tests: 'waived:D-050', by: 'coordinator' }, { at: t, task: 'T-002', refused: true },
      { at: t, task: 'T-001', clear: true, was: 'waived:D-050', why: 'x', by: 'coordinator' }]);
    spawnSync('sleep', ['0.05']);
    for (const days of ['1', '3']) {
      const m = p.team('metrics', '--days', days); assert.equal(m.status, 0, m.out);
      const cells = column(m.stdout, 'Red checks/runs');
      assert.equal(cells.length, Number(days), m.stdout);
      for (const c of cells) assert.match(c, /^\d+\/\d+$/, `--days ${days}: plain cell, no split: ${c}`);
      assert.equal(cells.at(-1), '4/5', `--days ${days}: today's row counts the reds`);
      assert.doesNotMatch(m.stdout, /unsplit|merged-main/, `--days ${days}: no split anywhere`);
      assert.equal(m.stdout.split('\n').filter((l) => /waiver/i.test(l) && !l.startsWith('|')).length, 0, `--days ${days}: no waivers line`);
    }
    // non-vacuity: the session window over the same rows shows the split and the waivers line
    const s = p.team('metrics'); assert.equal(s.status, 0, s.out);
    assert.match(column(s.stdout, 'Red checks/runs')[0], /^4\/5 \(change 1 · other 2: flake 0, environment 1, merged-main 1.*unsplit 1/);
    assert.equal(s.stdout.split('\n').filter((l) => /waiver/i.test(l) && !l.startsWith('|')).length, 1, s.stdout);
  } finally { p.done(); }
});

// ================================================================ T-479: a red run keeps its output tail

test('tail: a red hand-off keeps the last 40 lines of its output on the runs row; a green one keeps none', () => {
  const cmd = 'for i in $(seq 1 60); do echo "line $i"; done; echo "error: the real cause"; exit 1';
  const p = project([{ id: 'T-001' }], { commands: { handoff: cmd } });
  try {
    p.work('T-001'); const r = handoff(p, 'T-001'); assert.notEqual(r.status, 0, r.out);
    const [row] = runsOf(p, 'T-001', 'handoff'); assert.equal(row.pass, false);
    assert.equal(typeof row.tail, 'string', JSON.stringify(row));
    const ls = row.tail.split('\n'); assert.equal(ls.length, 40, row.tail);
    assert.equal(ls.at(-1), 'error: the real cause'); assert.equal(ls[0], 'line 22');
    assert.match(r.out, /field "tail"/, 'the refusal says where the tail is kept');
  } finally { p.done(); }
  const g = project([{ id: 'T-001' }], { commands: { handoff: 'echo fine' } });
  try {
    g.work('T-001'); handoff(g, 'T-001');
    const rs = runsOf(g, 'T-001', 'handoff'); assert.ok(rs.length >= 1); assert.ok(rs.every((x) => x.pass && x.tail === undefined), JSON.stringify(rs));
  } finally { g.done(); }
});

test('tail: a huge last line is capped in characters, keeping its end', () => {
  const p = project([{ id: 'T-001' }], { commands: { handoff: 'head -c 20000 /dev/zero | tr "\\0" x; echo " END"; exit 1' } });
  try {
    p.work('T-001'); assert.notEqual(handoff(p, 'T-001').status, 0);
    const [row] = runsOf(p, 'T-001', 'handoff'); assert.ok(row.tail.length <= 8000, String(row.tail.length)); assert.ok(row.tail.endsWith(' END'));
  } finally { p.done(); }
});

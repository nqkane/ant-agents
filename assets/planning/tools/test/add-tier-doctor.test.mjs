// T-322 (X-30, X-31; retro 2026-12-08): written before the build by a test writer who is not the builder (D-074),
// from the row's criteria, research/daily/2026-12-07.md fourth stop §3 recs 2-3 and the CLI surface only. Real temp
// projects and the real store, no fake git; each test runs a copied tool on a throwaway project.
//   1. `team task add` computes the tier and refuses a lower `--tier` (raise only), nothing written on refusal.
//   2. The tier 2 TESTS refusal prints the accepted form (a `Red:` line in a TESTS block by another agent, with the
//      `team note` command) and names each near-miss block it saw, so a note is not rewritten blind (T-276, T-280).
//   3. `team doctor` reports runs with no activity for 30 min (report only) and runs without a token count.
//   4. The Bash guard blocks `pkill` with the full-command-line flag, as it blocks `pgrep -f`.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   A1 `task add --files a,b` = the product paths the design names for the row (comma-separated; a glob is classified
//      as written). Computed tier = classify(--files alone when given, else the area's paths (OD-032, D-101 item 5;
//      replaces "--files never lower the area's tier", review 2026-12-08); neither = nothing to compute (tier as today: --tier or 1). --files naming no
//      path (' ' or ',') is refused, nothing written. No --tier → the computed tier is the row's. --tier below it → refused,
//      exit ≠ 0, naming the computed tier and a path that sets it; equal or higher → kept. The design file is not parsed.
//   A2 The TESTS refusal (every path: area-less `task set status=`, the owner's `pool claim`, `handoff`) prints an
//      example with a line that starts `Red:`, the command `team note <id> --by <another agent> --kind tests`, and one
//      line per near-miss block (kind TESTS, or any kind with a line starting `Red`), naming it by its note header
//      text `<stamp> · <by> · <KIND>`; a TESTS block whose Red line is not `Red:` quotes that line.
//   A3 Idle run = an agent in the store whose newest activity is ≥ budgets.idleRunMinutes (default 30 when the key is
//      absent) old. Activity = the newest of: its start (`since`), any file in its copy (agents[name].wc) outside .git/ (doctor's own git status rewrites .git/index), any file in
//      `<scratch root>/<name>/` of every root the scratchRoot pattern matches, its note blocks. One `! ` line naming
//      the agent, its task and the words "no activity"; nothing stopped, released or written to the store.
//   A4 Uncounted run = a stop row in agents.jsonl in the last 24 h whose effective tokens (after `agent book`) are
//      missing or 0. One `! ` line naming the agent, its task and the ready command
//      `agent book <name> --run <stop time ISO>`; a booking clears it. "Below the run's own total" is NOT tested:
//      the tool holds no run total other than the booking itself (open question in the TESTS note).
//   A5 Blocked: `pkill` with -f/--full in any flag group or position, through a path, sudo/env/timeout, or quoted in
//      `sh -c`. Allowed: `pkill -x`, `pkill -P <pid>`, a bare name, `kill <pid>`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check as guard } from '../hooks/guard-bash.mjs';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const MIN = 60_000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;

// A project: tools + config + a task list, a product remote with a small seed, pool copies cloned from it. The scratch
// root pattern points inside the temp project, so no real scratch folder on this machine counts as activity.
function project(tasks = [], { copies = [], budgets = {} } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't322-')));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'research', 'daily'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 2, path: 'full', kind: 'product', status: 'in-progress', ...t })).join('\n') + (tasks.length ? '\n' : ''));
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const b = { ...cfg.budgets, ...budgets }; if (!('idleRunMinutes' in budgets)) delete b.idleRunMinutes; // the default is the tool's
  Object.assign(cfg, { remote: 'remote.git', heavySlots: 2, pool: { ...cfg.pool, dir: 'pool', copies }, budgets: b,
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] },
    scratchRoot: `${tmp}/s/*/scratchpad` });
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  const write = (cwd, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); } };
  gitIn(seed, 'init', '-q', '-b', 'main'); write(seed, { 'crates/acme-kernel/src/lib.rs': 'base\n', 'README.md': 'r\n' });
  gitIn(seed, 'add', '.'); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wcs = Object.fromEntries(copies.map((c) => { const d = path.join(tmp, 'pool', c); gitIn(tmp, 'clone', '-q', 'remote.git', d); for (const [k, v] of Object.entries(ID)) gitIn(d, 'config', k, v); return [c, d]; }));
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100' };
  const team = (...a) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const tasksText = () => fs.readFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), 'utf8');
  const rows = () => tasksText().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const row = (id) => rows().find((t) => t.id === id);
  const commit = (cwd, files, msg) => { write(cwd, files); gitIn(cwd, 'add', ...Object.keys(files)); gitIn(cwd, 'commit', '-q', '-m', msg); };
  const logDir = path.join(tmp, 'state', 'logs');
  const log = (name, rs) => { fs.mkdirSync(logDir, { recursive: true }); fs.appendFileSync(path.join(logDir, `${name}.jsonl`), rs.map((r) => JSON.stringify(r) + '\n').join('')); };
  const note = (id) => { const f = path.join(tmp, 'tracking', 'notes', `${id}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  const stateFile = path.join(tmp, 'store', 'state.json');
  const state = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  const editState = (fn) => { const s = { rev: 0, fence: 0, claims: {}, agents: {}, ...state() }; fn(s); fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s)); };
  const start = (name, ...a) => { const r = team('agent', 'start', name, '--role', 'developer', ...a); assert.equal(r.status, 0, r.out); };
  return { tmp, wcs, team, tasksText, row, rows, commit, write, log, note, state, editState, start,
    done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

// ================================================================ 1. task add computes the tier (A1)
const addOut = (p, ...a) => p.team('task', 'add', '--title', 'new row', '--story', 'S', ...a);
const lastRow = (p) => p.rows().at(-1);

const REFUSED_ADDS = [
  ['kernel area, --tier 1, no --files (the area sets 2)', ['--area', 'kernel', '--tier', '1'], 'crates/acme-kernel'],
  ['kernel area, --tier 0, no --files', ['--area', 'kernel', '--tier', '0'], 'crates/acme-kernel'],
  ['app area, a crate manifest among the files (the T-280 case), --tier 1', ['--area', 'app', '--files', 'apps/acme-app/src/main.rs,apps/acme-app/Cargo.toml', '--tier', '1'], 'apps/acme-app/Cargo.toml'],
  ['commands area, a kernel file among the files, --tier 1', ['--area', 'commands', '--files', 'crates/acme-commands/src/a.rs,crates/acme-kernel/src/b.rs', '--tier', '1'], 'crates/acme-kernel/src/b.rs'],
  ['app area, an unknown path (unknown = tier 2), --tier 1', ['--area', 'app', '--files', 'apps/acme-app/src/a.rs,weird/thing.bin', '--tier', '1'], 'weird/thing.bin'],
  ['io area, a glob as the design names it, --tier 1', ['--area', 'io', '--files', 'crates/acme-io/**', '--tier', '1'], 'crates/acme-io/**'],
  ['improvement row (no area), a gate file, --tier 1', ['--kind', 'improvement', '--files', 'scripts/check.sh', '--tier', '1'], 'scripts/check.sh'],
  ['kernel area, only a docs file named, --tier 0 (highest matching rule: crates/acme-kernel/** is 2; ruling 2026-12-08)', ['--area', 'kernel', '--files', 'crates/acme-kernel/README.md', '--tier', '0'], 'crates/acme-kernel/README.md'],
  // 'kernel area, --files docs/a.md, --tier 0' was refused here (files never lower the area); OD-032/D-101 item 5 reverse
  // it: with --files the named files alone set the tier (merge-guard-files-tier.test.mjs T1).
];
for (const [what, args, file] of REFUSED_ADDS) {
  test(`task add: ${what} → refused, names tier 2 and ${file}; nothing written`, () => {
    const p = project([{ id: 'T-001', title: 'old', area: 'kernel' }]);
    try {
      const before = p.tasksText();
      const r = addOut(p, ...args);
      assert.notEqual(r.status, 0, r.out);
      assert.match(r.out, /tier 2/, `names the computed tier: ${r.out}`);
      assert.ok(r.out.includes(file), `names the path that sets it (${file}): ${r.out}`);
      assert.equal(p.tasksText(), before, 'no row written');
    } finally { p.done(); }
  });
}

for (const empty of [' ', ',', ' , ']) {
  test(`task add: kernel area, --files '${empty}' (no path), --tier 0 → refused naming --files; nothing written (review 2026-12-08)`, () => {
    const p = project([{ id: 'T-001', title: 'old', area: 'kernel' }]);
    try {
      const before = p.tasksText();
      const r = addOut(p, '--area', 'kernel', '--files', empty, '--tier', '0');
      assert.notEqual(r.status, 0, r.out);
      assert.match(r.out, /--files names no path/, r.out);
      assert.equal(p.tasksText(), before, 'no row written');
    } finally { p.done(); }
  });
}

const KEPT_ADDS = [
  ['kernel area, no --tier → the computed tier 2', ['--area', 'kernel'], 2],
  ['kernel area, --tier 2 (equal)', ['--area', 'kernel', '--tier', '2'], 2],
  ['app area, no --files, no --tier → 1', ['--area', 'app'], 1],
  ['app area, app source files, no --tier → 1', ['--area', 'app', '--files', 'apps/acme-app/src/a.rs'], 1],
  ['app area, --tier 2 (a raise is allowed)', ['--area', 'app', '--tier', '2'], 2],
  ['app area, a crate manifest among the files, no --tier → 2', ['--area', 'app', '--files', 'apps/acme-app/src/a.rs,apps/acme-app/Cargo.toml'], 2],
  ['kernel area, only a test file named, no --tier → 2 (highest matching rule; ruling 2026-12-08)', ['--area', 'kernel', '--files', 'crates/acme-kernel/tests/a.rs'], 2],
  ['improvement row, no area, no files, --tier 1 (nothing to compute)', ['--kind', 'improvement', '--tier', '1'], 1],
];
for (const [what, args, tier] of KEPT_ADDS) {
  test(`task add: ${what} → row tier ${tier}`, () => {
    const p = project([{ id: 'T-001', title: 'old', area: 'kernel' }]);
    try {
      const r = addOut(p, ...args); assert.equal(r.status, 0, r.out);
      const t = lastRow(p); assert.equal(t.id, 'T-002', r.out); assert.equal(t.tier, tier, `${what}: ${JSON.stringify(t)}`);
      assert.match(r.out, new RegExp(`T-002 \\[to-do\\] t${tier} `), r.out);
    } finally { p.done(); }
  });
}

// ================================================================ 2. the TESTS refusal says what it wants (A2)
const header = (p, id, by, kind) => {
  const m = p.note(id).split('\n').filter((l) => l.startsWith('### ') && l.endsWith(` · ${by} · ${kind}`));
  assert.equal(m.length, 1, `one ${kind} block by ${by} in ${id}'s note`); return m[0].slice(4);
};
const assertForm = (out, id, owner) => {
  assert.match(out, /^[ \t]*Red:[ \t]*\S/m, `prints an example line that starts "Red:": ${out}`);
  assert.match(out, new RegExp(`team note ${id} --by .+? --kind tests`, 'i'), `prints the note command: ${out}`);
  assert.ok(out.includes(owner), `names the owner it must not be: ${out}`);
};
const IMP = { id: 'T-010', title: 'tool work', kind: 'improvement', area: '', owner: 'dev1', reviewer: 'dev3' };
const toReview = (p) => p.team('task', 'set', 'T-010', 'status=in-review', '--by', 'dev1');

test('TESTS refusal, no block at all: prints the accepted form (Red: line, the team note command), status kept', () => {
  const p = project([IMP]);
  try {
    const r = toReview(p); assert.notEqual(r.status, 0, r.out);
    assertForm(r.out, 'T-010', 'dev1'); assert.equal(p.row('T-010').status, 'in-progress');
  } finally { p.done(); }
});

const NEAR = [
  ['a TESTS block by the owner', 'dev1', 'tests', 'TESTS', 'Tests.\nRed: 3 red on base', [/owner/i]],
  ['a TESTS block whose red line is "Red (trimmed…)" (T-276)', 'dev2', 'tests', 'TESTS', 'Tests.\nRed (trimmed): 3 red on base', ['Red (trimmed): 3 red on base']],
  ['a TESTS block with an empty Red:', 'dev2', 'tests', 'TESTS', 'Tests.\nRed:', []],
  ['a red test only in a REVIEW block (T-280)', 'dev3', 'review', 'REVIEW', 'Result: changes-requested\nRed: hostile test fails on base', [/TESTS/]],
  ['a Red: line in an EVIDENCE block', 'dev2', 'evidence', 'EVIDENCE', 'Evidence.\nRed: 2 red', [/TESTS/]],
];
for (const [what, by, kind, KIND, text, says] of NEAR) {
  test(`TESTS refusal names the near miss: ${what}`, () => {
    const p = project([IMP]);
    try {
      const n = p.team('note', 'T-010', '--by', by, '--kind', kind, text); assert.equal(n.status, 0, n.out);
      const r = toReview(p); assert.notEqual(r.status, 0, r.out);
      assertForm(r.out, 'T-010', 'dev1');
      const h = header(p, 'T-010', by, KIND);
      assert.ok(r.out.includes(h), `names the block "${h}": ${r.out}`);
      for (const s of says) if (typeof s === 'string') assert.ok(r.out.includes(s), `quotes "${s}": ${r.out}`); else assert.match(r.out, s);
      assert.equal(p.row('T-010').status, 'in-progress');
    } finally { p.done(); }
  });
}

test('TESTS refusal lists every near miss, each by its header', () => {
  const p = project([IMP]);
  try {
    for (const [by, kind, text] of [['dev1', 'tests', 'mine\nRed: x'], ['dev2', 'tests', 'Red (cut): y'], ['dev3', 'review', 'Result: changes-requested\nRed: z']]) {
      assert.equal(p.team('note', 'T-010', '--by', by, '--kind', kind, text).status, 0);
    }
    const r = toReview(p); assert.notEqual(r.status, 0, r.out);
    for (const [by, KIND] of [['dev1', 'TESTS'], ['dev2', 'TESTS'], ['dev3', 'REVIEW']]) {
      const h = header(p, 'T-010', by, KIND); assert.ok(r.out.includes(h), `lists "${h}": ${r.out}`);
    }
  } finally { p.done(); }
});

test('TESTS refusal: plain blocks with no Red line (a PLAN) are not listed as near misses', () => {
  const p = project([IMP]);
  try {
    assert.equal(p.team('note', 'T-010', '--by', 'coordinator', '--kind', 'plan', 'Tests first: dev2. Builder dev1.').status, 0);
    const r = toReview(p); assert.notEqual(r.status, 0, r.out);
    assert.ok(!r.out.includes(header(p, 'T-010', 'coordinator', 'PLAN')), `PLAN block not listed: ${r.out}`);
  } finally { p.done(); }
});

test('TESTS refusal: the same form and near miss at the owner\'s pool claim and at hand-off', () => {
  const T2 = { id: 'T-001', title: 'kernel work', area: 'kernel', owner: 'dev1', reviewer: 'dev3' };
  const p = project([T2], { copies: ['wcx'] });
  try {
    assert.equal(p.team('note', 'T-001', '--by', 'dev2', '--kind', 'tests', 'Tests.\nRed (trimmed): 3 red').status, 0);
    const h = header(p, 'T-001', 'dev2', 'TESTS');
    p.start('dev1', '--task', 'T-001');
    const c = p.team('pool', 'claim', '--holder', 'dev1', '--task', 'T-001'); assert.notEqual(c.status, 0, c.out);
    assertForm(c.out, 'T-001', 'dev1'); assert.ok(c.out.includes(h), `claim names "${h}": ${c.out}`);
    gitIn(p.wcs.wcx, 'checkout', '-q', '-b', 'T-001-x', 'origin/main');
    p.commit(p.wcs.wcx, { 'crates/acme-kernel/src/t.rs': 'x\n' }, '[dev1] T-001: work');
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1'); assert.notEqual(r.status, 0, r.out);
    assertForm(r.out, 'T-001', 'dev1'); assert.ok(r.out.includes(h), `hand-off names "${h}": ${r.out}`);
    assert.equal(p.row('T-001').status, 'in-progress');
  } finally { p.done(); }
});

test('TESTS refusal guard: a valid TESTS block by another agent still passes (status in-review)', () => {
  const p = project([IMP]);
  try {
    assert.equal(p.team('note', 'T-010', '--by', 'dev2', '--kind', 'tests', 'Tests.\nRed: 3 red on base').status, 0);
    const r = toReview(p); assert.equal(r.status, 0, r.out); assert.equal(p.row('T-010').status, 'in-review');
  } finally { p.done(); }
});

// ================================================================ 3a. doctor: runs with no activity (A3)
const T1 = { id: 'T-001', title: 'work', area: 'kernel', owner: 'dev1', reviewer: 'dev3' };
const idleLines = (out, name) => out.split('\n').filter((l) => l.startsWith('! ') && new RegExp(`\\b${name}\\b`).test(l) && /no activity/i.test(l));
const runAgent = (p, name, sinceAgo, extra = {}) => p.editState((s) => {
  s.agents[name] = { role: 'developer', task: 'T-001', wc: '', model: 'opus', since: Date.now() - sinceAgo, ...extra };
});
function backdate(dir, t) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name); if (e.isDirectory()) backdate(f, t); fs.utimesSync(f, t / 1000, t / 1000);
  }
  fs.utimesSync(dir, t / 1000, t / 1000);
}

test('doctor: an agent started 2 h ago with no activity since → one line (agent, task, "no activity"); nothing stopped', () => {
  const p = project([T1]);
  try {
    runAgent(p, 'dev1', 2 * HOUR);
    const r = p.team('doctor'); assert.equal(r.status, 0, r.out);
    const l = idleLines(r.out, 'dev1'); assert.equal(l.length, 1, r.out); assert.match(l[0], /T-001/, l[0]);
    assert.ok(p.state().agents.dev1, 'report only: the agent stays in the store');
  } finally { p.done(); }
});

test('doctor idle threshold: 35 min idle flagged, 25 min not (default 30 when budgets.idleRunMinutes is absent)', () => {
  const p = project([T1]);
  try {
    runAgent(p, 'dev1', 35 * MIN); runAgent(p, 'dev2', 25 * MIN);
    const out = p.team('doctor').out;
    assert.equal(idleLines(out, 'dev1').length, 1, out); assert.equal(idleLines(out, 'dev2').length, 0, out);
  } finally { p.done(); }
});

test('doctor idle threshold from config budgets.idleRunMinutes (one source): 10 → 15 min flagged; 60 → 45 min not', () => {
  for (const [limit, idle, flagged] of [[10, 15, 1], [60, 45, 0]]) {
    const p = project([T1], { budgets: { idleRunMinutes: limit } });
    try {
      runAgent(p, 'dev1', idle * MIN);
      const out = p.team('doctor').out; assert.equal(idleLines(out, 'dev1').length, flagged, `limit ${limit}, idle ${idle}: ${out}`);
    } finally { p.done(); }
  }
});

test('doctor idle: a file changed now deep in the agent\'s copy is activity; the same copy left untouched is not', () => {
  const p = project([T1], { copies: ['wcx'] });
  try {
    const old = Date.now() - 2 * HOUR; backdate(p.wcs.wcx, old);
    const claim = { holder: 'dev1', task: 'T-001', since: old, expiresAt: Date.now() + DAY };
    p.editState((s) => { s.claims.wcx = claim; }); runAgent(p, 'dev1', 2 * HOUR, { wc: 'wcx' });
    let out = p.team('doctor').out; assert.equal(idleLines(out, 'dev1').length, 1, `untouched copy: ${out}`);
    fs.writeFileSync(path.join(p.wcs.wcx, 'crates', 'acme-kernel', 'src', 'lib.rs'), 'edited now\n');
    out = p.team('doctor').out; assert.equal(idleLines(out, 'dev1').length, 0, `edited copy: ${out}`);
    assert.equal(p.state().claims.wcx?.holder, 'dev1', 'the claim is untouched');
  } finally { p.done(); }
});

test('doctor idle: a file changed now deep in the agent\'s scratch folder is activity (test writers work only there)', () => {
  const p = project([T1]);
  try {
    runAgent(p, 'dev2', 2 * HOUR);
    const deep = path.join(p.tmp, 's', 'sess1', 'scratchpad', 'dev2', 'T-001', 'tools', 'test');
    fs.mkdirSync(deep, { recursive: true }); fs.writeFileSync(path.join(deep, 'a.test.mjs'), 'x\n');
    backdate(path.join(p.tmp, 's'), Date.now() - 2 * HOUR);
    let out = p.team('doctor').out; assert.equal(idleLines(out, 'dev2').length, 1, `old scratch folder: ${out}`);
    fs.writeFileSync(path.join(deep, 'a.test.mjs'), 'y\n');
    out = p.team('doctor').out; assert.equal(idleLines(out, 'dev2').length, 0, `scratch file written now: ${out}`);
    // another agent's folder written now is not dev2's activity
    runAgent(p, 'dev3', 2 * HOUR); fs.mkdirSync(path.join(p.tmp, 's', 'sess1', 'scratchpad', 'dev4'), { recursive: true });
    fs.writeFileSync(path.join(p.tmp, 's', 'sess1', 'scratchpad', 'dev4', 'b'), 'z\n');
    out = p.team('doctor').out; assert.equal(idleLines(out, 'dev3').length, 1, `dev4's file is not dev3's activity: ${out}`);
  } finally { p.done(); }
});

test('doctor idle: a note block by the agent written now is activity', () => {
  const p = project([T1]);
  try {
    runAgent(p, 'dev1', 2 * HOUR);
    assert.equal(idleLines(p.team('doctor').out, 'dev1').length, 1);
    assert.equal(p.team('note', 'T-001', '--by', 'dev1', '--kind', 'checkpoint', 'still working').status, 0);
    const out = p.team('doctor').out; assert.equal(idleLines(out, 'dev1').length, 0, out);
  } finally { p.done(); }
});

// ================================================================ 3b. doctor: runs without a token count (A4)
const iso = (t) => new Date(t).toISOString();
const bookLines = (out, at) => out.split('\n').filter((l) => l.startsWith('! ') && l.includes(iso(at)));

test('doctor: a run stopped 2 h ago without tokens, and a legacy 0 → one line each with the ready agent book command', () => {
  const p = project([T1]);
  try {
    const a1 = Date.now() - 2 * HOUR; const a2 = Date.now() - 3 * HOUR;
    p.log('agents', [
      { at: a1, name: 'dev3', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR },
      { at: a2, name: 'qa', role: 'qa', task: 'T-001', model: 'opus', ms: HOUR, tokens: 0 },
    ]);
    const out = p.team('doctor').out;
    for (const [at, name] of [[a1, 'dev3'], [a2, 'qa']]) {
      const l = bookLines(out, at); assert.equal(l.length, 1, `${name}: ${out}`);
      assert.ok(l[0].includes(`agent book ${name} --run ${iso(at)}`), `ready command: ${l[0]}`); assert.match(l[0], /T-001/);
    }
  } finally { p.done(); }
});

test('doctor bookings: a counted run, an uncounted run older than 24 h → no line; a booking clears an uncounted run', () => {
  const p = project([T1]);
  try {
    const counted = Date.now() - HOUR; const old = Date.now() - 30 * HOUR; const open = Date.now() - 2 * HOUR;
    p.log('agents', [
      { at: counted, name: 'dev1', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR, tokens: 81234 },
      { at: old, name: 'dev2', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR },
      { at: open, name: 'dev3', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR },
    ]);
    let out = p.team('doctor').out;
    assert.equal(bookLines(out, counted).length, 0, out); assert.equal(bookLines(out, old).length, 0, out);
    assert.equal(bookLines(out, open).length, 1, out);
    const b = p.team('agent', 'book', 'dev3', '--run', iso(open), '--tokens', '79588', '--by', 'coordinator'); assert.equal(b.status, 0, b.out);
    out = p.team('doctor').out; assert.equal(bookLines(out, open).length, 0, `booked: ${out}`);
  } finally { p.done(); }
});

test('doctor bookings: a run stopped with --tokens unknown is reported at once', () => {
  const p = project([T1]);
  try {
    p.start('dev2', '--task', 'T-001');
    assert.equal(p.team('agent', 'stop', 'dev2', '--tokens', 'unknown').status, 0);
    const out = p.team('doctor').out;
    assert.ok(out.split('\n').some((l) => l.startsWith('! ') && l.includes('agent book dev2 --run ')), out);
  } finally { p.done(); }
});

// ================================================================ 4. guard: pkill with the full-command-line flag (A5)
const PKILL_BLOCKED = [
  'pkill -f cargo', 'pkill -f "node tools/team.mjs"', 'pkill --full sweep', 'pkill -9 -f cargo', 'pkill -f -9 cargo',
  'pkill -ef cargo', 'pkill -fx cargo', 'pkill -u user -f cargo', 'pkill --signal KILL -f x', 'true && pkill -f x',
  'x; pkill -f y', '(pkill -f x)', 'sleep 1 | pkill -f x', 'sudo pkill -f x', 'env pkill -f x', 'timeout 5 pkill -f x',
  '/usr/bin/pkill -f x', 'sh -c "pkill -f x"', "bash -c 'pkill -f x'",
];
const PKILL_ALLOWED = ['pkill -x cargo', 'pkill -P 1234', 'pkill cargo', 'kill 1234', 'kill -9 1234', 'kill -TERM 1234', 'node tools/team.mjs wait --pid 12'];

test('guard: pkill with the full-command-line flag is blocked in every form', () => {
  for (const c of PKILL_BLOCKED) {
    const why = guard(c); assert.ok(why, `should block: ${c}`); assert.match(why, /pkill/, `reason names pkill: ${c} → ${why}`);
  }
});
test('guard: exact-name, parent-PID and PID kills pass', () => {
  for (const c of PKILL_ALLOWED) assert.equal(guard(c), null, `should allow: ${c}`);
});
test('guard: the hook process exits 2 on pkill -f', () => {
  const r = spawnSync(process.execPath, [path.join(SRC, 'tools', 'hooks', 'guard-bash.mjs')], { input: JSON.stringify({ tool_input: { command: 'pkill -f cargo' } }), encoding: 'utf8' });
  assert.equal(r.status, 2, r.stderr); assert.match(r.stderr, /pkill/);
});

// T-341 (D-085; session-end 2026-12-08 rec 3): written before the build by a test writer who is neither the builder
// nor the reviewer (D-074, D-085 item 2), from D-085's decision, failure modes and test strategy and the CLI surface
// only. Real temp projects and the real store, no fake; each test runs a copied tool on a throwaway project.
//   1. A TESTS block counts with `Red:` alone on its line and the text on the directly following lines.
//   2. A tier 2 full row names three different configured people: owner, reviewer, tester.
//   3. `agent start` is refused over an open run or an unbooked last run; `agent book --lost` is the way out.
//   4. Scratch scripts take the copy path: `team slot` checks the claim and passes TEAM_WC/TEAM_HOLDER; the Bash
//      guard refuses running a scratch script that names a pool copy; doctor lists such scripts.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   R1 The refusal's "Accepted form" shows the next-line form as a line that is only `Red:` (indent allowed) directly
//      followed by a line with text; the same-line form stays (`Red: <text>`).
//   R2 "Header next" is a raw `### ` header line under `Red:`; the note file splits there, so the TESTS block ends at
//      `Red:`. A ` ###` line that `team note` indented is not tested.
//   R3 `task set ... tester=X` needs `--by coordinator`, like `tests=`; refusals of item 2 exit ≠ 0 and write nothing.
//      Messages name the word "tester" when the tester is missing, and the offending name when it is a duplicate or
//      unknown. `task set tier=2` that makes a row tier 2 full is judged like a set naming a person.
//   R4 `agent book <name> --run <iso> --lost "<reason>" --by coordinator` writes a correction row
//      `{correction: true, name, run, lost: "<reason>"}` with no tokens; `team cost` still counts that run as one
//      "without a token count". The newest run of the name decides; its age does not matter; tokens 0 = no count.
//   R5 `team slot` judges the copy by its real path (a link into the pool counts as the pool); TEAM_WC is the real
//      absolute path of the copy. Outside the pool TEAM_WC and TEAM_HOLDER are not set.
//   R6 Guard: "the pool directory from config" = config pool.dir resolved against the planning root. A script is
//      checked when it is the first word of a command, or the first non-flag operand of sh/bash/node/python3. A
//      script whose only mention of a copy is a comment without `cd`/`-C`/`--manifest-path` passes.
//   R7 Doctor: one line per scratch file that names a copy, containing the file's absolute path; the file stays.
// Not tested here: the store transaction around two concurrent `task set` (D-085 failure mode, item 2); the
// store.contract.test.mjs keys (builder adds them, D-085 Contracts).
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
const iso = (t) => new Date(t).toISOString();

// A project: tools + config + a task list, a product remote with a small seed, pool copies cloned from it. The scratch
// root pattern points inside the temp project (s/<session>/scratchpad/<agent>/).
function project(tasks = [], { copies = [] } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't341-')));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'research', 'daily'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 2, path: 'full', kind: 'product', status: 'in-progress', ...t })).join('\n') + (tasks.length ? '\n' : ''));
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const allCopies = ['wc-1', 'wc-2', 'wc-3', 'wc-4'];
  Object.assign(cfg, { developers: 4, remote: 'remote.git', heavySlots: 2, pool: { ...cfg.pool, dir: 'pool', copies: allCopies },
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
  delete env.TEAM_WC; delete env.TEAM_HOLDER;
  const teamIn = (cwd, ...a) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const team = (...a) => teamIn(tmp, ...a);
  const tasksText = () => fs.readFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), 'utf8');
  const rows = () => tasksText().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const row = (id) => rows().find((t) => t.id === id);
  const logDir = path.join(tmp, 'state', 'logs'); const agentsLog = path.join(logDir, 'agents.jsonl');
  const log = (name, rs) => { fs.mkdirSync(logDir, { recursive: true }); fs.appendFileSync(path.join(logDir, `${name}.jsonl`), rs.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)) + '\n').join('')); };
  const logRows = () => (fs.existsSync(agentsLog) ? fs.readFileSync(agentsLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const noteFile = (id) => path.join(tmp, 'tracking', 'notes', `${id}.md`);
  const rawNote = (id, text) => { fs.mkdirSync(path.dirname(noteFile(id)), { recursive: true }); if (!fs.existsSync(noteFile(id))) fs.writeFileSync(noteFile(id), `# ${id} notes (append-only, newest last)\n`); fs.appendFileSync(noteFile(id), text); };
  const stateFile = path.join(tmp, 'store', 'state.json');
  const stateText = () => (fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : '');
  const state = () => { try { return JSON.parse(stateText()); } catch { return {}; } };
  const start = (name, ...a) => { const r = team('agent', 'start', name, '--role', 'developer', ...a); assert.equal(r.status, 0, r.out); return r; };
  const scratchDir = (agent) => { const d = path.join(tmp, 's', 'sess1', 'scratchpad', agent); fs.mkdirSync(d, { recursive: true }); return d; };
  return { tmp, wcs, team, teamIn, tasksText, rows, row, log, logRows, rawNote, state, stateText, stateFile, start, scratchDir,
    done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

// ================================================================ 1. `Red:` with its text on the next line
const IMP = { id: 'T-010', title: 'tool work', kind: 'improvement', area: '', owner: 'dev1', reviewer: 'dev3' };
const toReview = (p) => p.team('task', 'set', 'T-010', 'status=in-review', '--by', 'dev1');
const FENCE = '```';

const RED_PASS = [
  ['same line (today)', 'Tests first: a.test.mjs.\nRed: 3 red on base, each for the asserted reason'],
  ['next line', 'Tests first: a.test.mjs.\nRed:\n3 red on base, each for the asserted reason'],
  ['next line, trailing spaces after Red:', 'Tests first.\nRed:   \n3 red on base'],
  ['next line, several lines', 'Tests first.\nRed:\n- a: red, no tester field\n- b: red, start not refused'],
  ['fenced next line (the fence line is skipped)', `Tests first.\nRed:\n${FENCE}\nnot ok 1 - three people on a tier 2 row\n${FENCE}`],
  ['next line, CRLF note', 'Tests first.\r\nRed:\r\n3 red on base\r\n'],
];
for (const [what, text] of RED_PASS) {
  test(`TESTS Red form counts: ${what} → in-review`, () => {
    const p = project([IMP]);
    try {
      const n = p.team('note', 'T-010', '--by', 'dev2', '--kind', 'tests', text); assert.equal(n.status, 0, n.out);
      const r = toReview(p); assert.equal(r.status, 0, r.out); assert.equal(p.row('T-010').status, 'in-review');
    } finally { p.done(); }
  });
}

const RED_REFUSED = [
  ['blank line between Red: and the text', 'dev2', 'tests', 'Tests first.\nRed:\n\n3 red on base'],
  ['blank line between, CRLF', 'dev2', 'tests', 'Tests first.\r\nRed:\r\n\r\n3 red on base'],
  ['another label next', 'dev2', 'tests', 'Tests first.\nRed:\nGreen: 0 of 3'],
  ['Red: at the end of the block', 'dev2', 'tests', 'Tests first.\nRed:'],
  ['only fence lines under Red:', 'dev2', 'tests', `Tests first.\nRed:\n${FENCE}\n${FENCE}`],
  ['next-line form in a REVIEW block', 'dev2', 'review', 'Result: changes-requested\nRed:\n3 red on base'],
  ['next-line form written by the owner', 'dev1', 'tests', 'Tests first.\nRed:\n3 red on base'],
];
for (const [what, by, kind, text] of RED_REFUSED) {
  test(`TESTS Red form refused: ${what} → status kept, block named as a near miss`, () => {
    const p = project([IMP]);
    try {
      const n = p.team('note', 'T-010', '--by', by, '--kind', kind, text); assert.equal(n.status, 0, n.out);
      const r = toReview(p); assert.notEqual(r.status, 0, r.out); assert.equal(p.row('T-010').status, 'in-progress');
      assert.ok(r.out.includes(` · ${by} · ${kind.toUpperCase()}`), `the block is named as a near miss: ${r.out}`);
    } finally { p.done(); }
  });
}

test('TESTS Red form refused: a raw ### header directly under Red: ends the block (R2)', () => {
  const p = project([IMP]);
  try {
    p.rawNote('T-010', '\n### 2026-12-08 10:00 · dev2 · TESTS\nTests first.\nRed:\n### 2026-12-08 10:01 · dev3 · PLAN\n3 red on base\n');
    const r = toReview(p); assert.notEqual(r.status, 0, r.out); assert.equal(p.row('T-010').status, 'in-progress');
  } finally { p.done(); }
});

test('TESTS refusal message shows both accepted forms (same line and next line, R1)', () => {
  const p = project([IMP]);
  try {
    const r = toReview(p); assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /^[ \t"]*Red:[ \t]*\S/m, `same-line form: ${r.out}`);
    assert.match(r.out, /^[ \t"]*Red:[ \t]*\r?\n[ \t"]*\S/m, `next-line form (Red: alone, text on the next line): ${r.out}`);
  } finally { p.done(); }
});

test('TESTS next-line form counts at the owner\'s pool claim too (one function for every path)', () => {
  const T2 = { id: 'T-001', title: 'kernel work', area: 'kernel', owner: 'dev1', reviewer: 'dev3' };
  const p = project([T2], { copies: ['wc-1'] });
  try {
    assert.equal(p.team('note', 'T-001', '--by', 'dev2', '--kind', 'tests', 'Tests first.\nRed:\n3 red on base').status, 0);
    p.start('dev1', '--task', 'T-001');
    const c = p.team('pool', 'claim', '--holder', 'dev1', '--task', 'T-001'); assert.equal(c.status, 0, c.out);
  } finally { p.done(); }
});

// ================================================================ 2. three people on a tier 2 full row
const add = (p, ...a) => p.team('task', 'add', '--title', 'new row', '--story', 'S', '--area', 'kernel', ...a);
const OLD = { id: 'T-001', title: 'old', area: 'kernel', status: 'done', owner: 'dev4', reviewer: 'dev5' };
const refusedAdd = (p, r, says) => {
  assert.notEqual(r.status, 0, r.out);
  assert.equal(p.rows().length, 1, `no row written: ${r.out}`);
  for (const s of says) if (typeof s === 'string') assert.ok(r.out.includes(s), `names "${s}": ${r.out}`); else assert.match(r.out, s);
};

test('task add tier 2 full with owner, reviewer and tester, all different → row written with tester', () => {
  const p = project([OLD]);
  try {
    const r = add(p, '--owner', 'dev1', '--reviewer', 'dev2', '--tester', 'dev3'); assert.equal(r.status, 0, r.out);
    const t = p.rows().at(-1); assert.equal(t.tier, 2, r.out); assert.equal(t.tester, 'dev3', JSON.stringify(t));
  } finally { p.done(); }
});

for (const [what, args] of [
  ['owner and reviewer, no tester', ['--owner', 'dev1', '--reviewer', 'dev2']],
  ['owner and tester, no reviewer', ['--owner', 'dev1', '--tester', 'dev3']],
  ['reviewer and tester, no owner', ['--reviewer', 'dev2', '--tester', 'dev3']],
  ['owner only', ['--owner', 'dev1']],
]) {
  test(`task add tier 2 full naming ${what} → refused, nothing written`, () => {
    const p = project([OLD]);
    try { refusedAdd(p, add(p, ...args), [/owner|reviewer|tester/]); } finally { p.done(); }
  });
}
test('task add tier 2 full, two of three named: the refusal names the missing tester', () => {
  const p = project([OLD]);
  try { refusedAdd(p, add(p, '--owner', 'dev1', '--reviewer', 'dev2'), [/tester/i]); } finally { p.done(); }
});

for (const [what, o, r, t, dup] of [
  ['owner = reviewer', 'dev1', 'dev1', 'dev3', 'dev1'],
  ['owner = tester', 'dev1', 'dev2', 'dev1', 'dev1'],
  ['reviewer = tester', 'dev1', 'dev2', 'dev2', 'dev2'],
  ['owner = reviewer in another letter case', 'dev1', 'DEV1', 'dev3', 'dev1'],
  ['owner = tester in another letter case', 'Dev1', 'dev2', 'dev1', 'dev1'],
  ['reviewer = tester in another letter case', 'dev1', 'dev2', 'Dev2', 'dev2'],
  ['all three the same', 'dev1', 'dev1', 'dev1', 'dev1'],
]) {
  test(`task add tier 2 full, ${what} → refused, nothing written`, () => {
    const p = project([OLD]);
    try { refusedAdd(p, add(p, '--owner', o, '--reviewer', r, '--tester', t), [new RegExp(dup, 'i')]); } finally { p.done(); }
  });
}

for (const [what, o, r, t, bad] of [
  ['unknown tester', 'dev1', 'dev2', 'dev9', 'dev9'],
  ['unknown owner', 'bob', 'dev2', 'dev3', 'bob'],
  ['unknown reviewer', 'dev1', 'alice', 'dev3', 'alice'],
]) {
  test(`task add tier 2 full, ${what} → refused naming it, nothing written`, () => {
    const p = project([OLD]);
    try { refusedAdd(p, add(p, '--owner', o, '--reviewer', r, '--tester', t), [bad]); } finally { p.done(); }
  });
}

test('task add tier 2 full naming nobody (unassigned queue row) → written (X-28 floor)', () => {
  const p = project([OLD]);
  try { const r = add(p); assert.equal(r.status, 0, r.out); assert.equal(p.rows().length, 2); } finally { p.done(); }
});
test('task add on a tier 1 row or a light tier 2 row with only owner and reviewer → written (rule is tier 2 full)', () => {
  const p = project([OLD]);
  try {
    const a = p.team('task', 'add', '--title', 't1', '--area', 'app', '--owner', 'dev1', '--reviewer', 'dev2'); assert.equal(a.status, 0, a.out);
    const b = add(p, '--path', 'light', '--owner', 'dev1', '--reviewer', 'dev2'); assert.equal(b.status, 0, b.out);
    assert.equal(p.rows().length, 3);
  } finally { p.done(); }
});

// rows set up directly (to-do, tier 2 full, kernel area)
const TODO = (x = {}) => ({ id: 'T-002', title: 'kernel work', area: 'kernel', status: 'to-do', owner: 'dev1', reviewer: 'dev2', ...x });
const set = (p, ...a) => p.team('task', 'set', 'T-002', ...a);

test('status=in-progress on a tier 2 full to-do row without a tester → refused naming the tester; with one → moves', () => {
  const p = project([OLD, TODO()]);
  try {
    const r = set(p, 'status=in-progress', '--by', 'coordinator'); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /tester/i);
    assert.equal(p.row('T-002').status, 'to-do');
    const s = set(p, 'tester=dev3', '--by', 'coordinator'); assert.equal(s.status, 0, s.out); assert.equal(p.row('T-002').tester, 'dev3');
    const m = set(p, 'status=in-progress', '--by', 'coordinator'); assert.equal(m.status, 0, m.out); assert.equal(p.row('T-002').status, 'in-progress');
  } finally { p.done(); }
});

test('tester= is set only by the coordinator (R3)', () => {
  const p = project([OLD, TODO()]);
  try {
    const before = p.tasksText();
    const r = set(p, 'tester=dev3', '--by', 'dev1'); assert.notEqual(r.status, 0, r.out); assert.equal(p.tasksText(), before);
  } finally { p.done(); }
});

for (const [what, args, bad] of [
  ['tester = owner', ['tester=dev1'], 'dev1'],
  ['tester = reviewer in another letter case', ['tester=DEV2'], 'dev2'],
  ['unknown tester', ['tester=dev9'], 'dev9'],
]) {
  test(`task set ${what} on a tier 2 full row → refused, nothing written`, () => {
    const p = project([OLD, TODO()]);
    try {
      const before = p.tasksText();
      const r = set(p, ...args, '--by', 'coordinator'); assert.notEqual(r.status, 0, r.out); assert.match(r.out, new RegExp(bad, 'i'));
      assert.equal(p.tasksText(), before);
    } finally { p.done(); }
  });
}

for (const [what, args, dup] of [
  ['reviewer = tester', ['reviewer=dev3'], 'dev3'],
  ['owner = tester', ['owner=Dev3'], 'dev3'],
  ['owner = reviewer', ['owner=dev2'], 'dev2'],
]) {
  test(`task set naming a person: ${what} on a row with a tester → refused, nothing written`, () => {
    const p = project([OLD, TODO({ tester: 'dev3' })]);
    try {
      const before = p.tasksText();
      const r = set(p, ...args, '--by', 'coordinator'); assert.notEqual(r.status, 0, r.out); assert.match(r.out, new RegExp(dup, 'i'));
      assert.equal(p.tasksText(), before);
    } finally { p.done(); }
  });
}

test('tier raised 1 → 2 on a full row whose reviewer is its tester → refused, tier kept', () => {
  const p = project([OLD, TODO({ tier: 1, tester: 'dev2' })]);
  try {
    const r = set(p, 'tier=2', '--by', 'coordinator'); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /dev2/);
    assert.equal(p.row('T-002').tier, 1);
  } finally { p.done(); }
});

test('owner\'s pool claim on a to-do tier 2 row without a tester → refused (a TESTS block exists); after the tester is named → claimed', () => {
  const p = project([OLD, TODO()], { copies: ['wc-1'] });
  try {
    assert.equal(p.team('note', 'T-002', '--by', 'dev3', '--kind', 'tests', 'Tests first.\nRed: 3 red on base').status, 0);
    p.start('dev1', '--task', 'T-002');
    const c = p.team('pool', 'claim', '--holder', 'dev1', '--task', 'T-002'); assert.notEqual(c.status, 0, c.out); assert.match(c.out, /tester/i);
    assert.equal(set(p, 'tester=dev3', '--by', 'coordinator').status, 0);
    const d = p.team('pool', 'claim', '--holder', 'dev1', '--task', 'T-002'); assert.equal(d.status, 0, d.out);
  } finally { p.done(); }
});

test('the tester\'s own pool claim for the row passes', () => {
  const p = project([OLD, TODO({ tester: 'dev3', status: 'in-progress' })], { copies: ['wc-1'] });
  try {
    p.start('dev3', '--task', 'T-002');
    const c = p.team('pool', 'claim', '--holder', 'dev3', '--task', 'T-002'); assert.equal(c.status, 0, c.out);
  } finally { p.done(); }
});

const IMP3 = { ...IMP, tester: 'dev2' };
for (const [what, by, ok] of [
  ['by the tester → counts', 'dev2', true],
  ['by the reviewer (not the tester) → does not count', 'dev3', false],
  ['by a third agent (not the tester) → does not count', 'dev4', false],
]) {
  test(`with a tester set, a TESTS block ${what}`, () => {
    const p = project([IMP3]);
    try {
      assert.equal(p.team('note', 'T-010', '--by', by, '--kind', 'tests', 'Tests first.\nRed: 3 red on base').status, 0);
      const r = toReview(p);
      if (ok) { assert.equal(r.status, 0, r.out); assert.equal(p.row('T-010').status, 'in-review'); }
      else { assert.notEqual(r.status, 0, r.out); assert.equal(p.row('T-010').status, 'in-progress'); }
    } finally { p.done(); }
  });
}

test('an old in-progress row with no tester is judged as today: a reviewer-written TESTS block counts, other sets pass', () => {
  const p = project([IMP]);
  try {
    assert.equal(p.team('task', 'set', 'T-010', 'criteria=c2').status, 0);
    assert.equal(p.team('note', 'T-010', '--by', 'dev3', '--kind', 'tests', 'Tests first.\nRed: 3 red on base').status, 0);
    const r = toReview(p); assert.equal(r.status, 0, r.out); assert.equal(p.row('T-010').status, 'in-review');
  } finally { p.done(); }
});

test('waiver: tests=waived:D-NNN lifts the tester (in-progress passes with two people), owner ≠ reviewer stays', () => {
  const p = project([OLD, TODO()]);
  try {
    // T-370 (D-091 a): the waiver's basis, the literal in the D file
    fs.mkdirSync(path.join(p.tmp, 'tracking', 'approvals'), { recursive: true }); fs.writeFileSync(path.join(p.tmp, 'tracking', 'approvals', 'D-001.md'), '# D-001\n- tests=waived:D-001 (fixture basis)\n');
    assert.equal(set(p, 'tests=waived:D-001', '--by', 'coordinator').status, 0);
    const m = set(p, 'status=in-progress', '--by', 'coordinator'); assert.equal(m.status, 0, m.out); assert.equal(p.row('T-002').status, 'in-progress');
    const before = p.tasksText();
    const r = set(p, 'reviewer=Dev1', '--by', 'coordinator'); assert.notEqual(r.status, 0, r.out); assert.equal(p.tasksText(), before);
  } finally { p.done(); }
});

// ================================================================ 3. no restart over an open or unbooked run
const T1 = { id: 'T-001', title: 'work', area: 'kernel', owner: 'dev1', reviewer: 'dev3', tester: 'dev2' };
const startRaw = (p, name) => p.team('agent', 'start', name, '--role', 'developer', '--task', 'T-001');
const refusedStart = (p, name, says) => {
  const before = p.stateText(); const logBefore = p.logRows().length;
  const r = startRaw(p, name);
  assert.equal(r.status, 2, `exit 2: ${r.out}`);
  assert.equal(p.stateText(), before, 'store untouched'); assert.equal(p.logRows().length, logBefore, 'log untouched');
  for (const s of says) if (typeof s === 'string') assert.ok(r.out.includes(s), `names "${s}": ${r.out}`); else assert.match(r.out, s);
  return r;
};
const lastStop = (p, name) => p.logRows().filter((r) => !r.correction && r.name === name).at(-1);
const withoutCount = (p) => Number(/(\d+) without a token count/.exec(p.team('cost', '--days', '7').out)?.[1]);

test('agent start over an open run → refused (exit 2), names agent stop, run kept', () => {
  const p = project([T1]);
  try {
    p.start('dev2', '--task', 'T-001'); const since = p.state().agents.dev2.since;
    refusedStart(p, 'dev2', ['agent stop dev2']);
    assert.equal(p.state().agents.dev2.since, since);
  } finally { p.done(); }
});

test('agent start after stop --tokens unknown → refused (exit 2), names agent book; store identical', () => {
  const p = project([T1]);
  try {
    p.start('dev2', '--task', 'T-001'); assert.equal(p.team('agent', 'stop', 'dev2', '--tokens', 'unknown').status, 0);
    refusedStart(p, 'dev2', ['agent book dev2']);
  } finally { p.done(); }
});

for (const [what, extra] of [['no tokens key', {}], ['legacy tokens 0', { tokens: 0 }]]) {
  test(`agent start when the newest run of the name has ${what}, 3 days old → refused (age does not matter)`, () => {
    const p = project([T1]);
    try {
      p.log('agents', [{ at: Date.now() - 4 * DAY, name: 'dev2', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR, tokens: 5000 },
        { at: Date.now() - 3 * DAY, name: 'dev2', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR, ...extra }]);
      refusedStart(p, 'dev2', ['agent book dev2']);
    } finally { p.done(); }
  });
}

test('agent start after the run is booked with --tokens → passes', () => {
  const p = project([T1]);
  try {
    p.start('dev2', '--task', 'T-001'); assert.equal(p.team('agent', 'stop', 'dev2', '--tokens', 'unknown').status, 0);
    const at = lastStop(p, 'dev2').at;
    const b = p.team('agent', 'book', 'dev2', '--run', iso(at), '--tokens', '81234', '--by', 'coordinator'); assert.equal(b.status, 0, b.out);
    p.start('dev2', '--task', 'T-001');
  } finally { p.done(); }
});

test('agent book --lost: correction row with lost, start passes, the run still counts as uncounted (R4)', () => {
  const p = project([T1]);
  try {
    p.start('dev2', '--task', 'T-001'); assert.equal(p.team('agent', 'stop', 'dev2', '--tokens', 'unknown').status, 0);
    const at = lastStop(p, 'dev2').at; const uncountedBefore = withoutCount(p); assert.equal(uncountedBefore, 1);
    const b = p.team('agent', 'book', 'dev2', '--run', iso(at), '--lost', 'session closed before the count', '--by', 'coordinator'); assert.equal(b.status, 0, b.out);
    const c = p.logRows().at(-1);
    assert.equal(c.correction, true); assert.equal(c.name, 'dev2'); assert.equal(c.run, at); assert.equal(c.lost, 'session closed before the count'); assert.ok(!c.tokens, JSON.stringify(c));
    assert.equal(withoutCount(p), uncountedBefore, 'cost still counts the lost run as without a token count');
    p.start('dev2', '--task', 'T-001');
  } finally { p.done(); }
});

test('agent book --lost is the coordinator\'s; without a reason it is refused; nothing written', () => {
  const p = project([T1]);
  try {
    p.start('dev2', '--task', 'T-001'); assert.equal(p.team('agent', 'stop', 'dev2', '--tokens', 'unknown').status, 0);
    const at = lastStop(p, 'dev2').at; const n = p.logRows().length;
    assert.notEqual(p.team('agent', 'book', 'dev2', '--run', iso(at), '--lost', 'x', '--by', 'dev2').status, 0);
    assert.notEqual(p.team('agent', 'book', 'dev2', '--run', iso(at), '--lost', '--by', 'coordinator').status, 0);
    assert.equal(p.logRows().length, n);
  } finally { p.done(); }
});

test('another name\'s uncounted run does not block; an older uncounted run behind a counted one does not block', () => {
  const p = project([T1]);
  try {
    p.log('agents', [{ at: Date.now() - 2 * HOUR, name: 'dev3', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR },
      { at: Date.now() - 3 * HOUR, name: 'dev2', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR },
      { at: Date.now() - HOUR, name: 'dev2', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR, tokens: 4000 }]);
    p.start('dev2', '--task', 'T-001');
  } finally { p.done(); }
});

test('agent start, first run ever and after stop --tokens N → passes', () => {
  const p = project([T1]);
  try {
    p.start('dev2', '--task', 'T-001'); assert.equal(p.team('agent', 'stop', 'dev2', '--tokens', '12000').status, 0);
    p.start('dev2', '--task', 'T-001');
  } finally { p.done(); }
});

test('agent start with a row of agents.jsonl that does not parse → refused with the reason, store untouched', () => {
  const p = project([T1]);
  try {
    p.log('agents', [{ at: Date.now() - HOUR, name: 'dev2', role: 'developer', task: 'T-001', model: 'opus', ms: HOUR, tokens: 4000 }, '{not json']);
    const before = p.stateText();
    const r = startRaw(p, 'dev2'); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /agents\.jsonl/);
    assert.equal(p.stateText(), before);
  } finally { p.done(); }
});

// ================================================================ 4a. team slot takes the copy path
const T1S = { id: 'T-001', title: 'work', area: 'kernel', tier: 1, owner: 'dev1', reviewer: 'dev3' };
const T2S = { id: 'T-002', title: 'work 2', area: 'kernel', tier: 1, owner: 'dev2', reviewer: 'dev3' };
const SHOW = 'echo "wc=[$TEAM_WC] holder=[$TEAM_HOLDER]"';
const slotIn = (p, cwd, holder, ...a) => p.teamIn(cwd, 'slot', 'test', '--holder', holder, ...a, '--', SHOW);
function claimed() { // dev1 holds wc-1 (T-001), dev2 holds wc-2 (T-002); wc-3 is free
  const p = project([T1S, T2S], { copies: ['wc-1', 'wc-2', 'wc-3'] });
  p.start('dev1', '--task', 'T-001'); p.start('dev2', '--task', 'T-002');
  for (const [h, t] of [['dev1', 'T-001'], ['dev2', 'T-002']]) { const c = p.team('pool', 'claim', '--holder', h, '--task', t); assert.equal(c.status, 0, c.out); }
  assert.equal(p.state().claims['wc-1']?.holder, 'dev1', JSON.stringify(p.state().claims)); assert.equal(p.state().claims['wc-2']?.holder, 'dev2');
  return p;
}
const ranNot = (r) => assert.ok(!/wc=\[/.test(r.stdout), `the command did not run: ${r.out}`);

test('slot in the holder\'s own copy (by cwd and by --wc) → runs with TEAM_WC = the copy, TEAM_HOLDER = the holder', () => {
  const p = claimed();
  try {
    const want = `wc=[${path.join(p.tmp, 'pool', 'wc-1')}] holder=[dev1]`;
    const a = slotIn(p, p.wcs['wc-1'], 'dev1'); assert.equal(a.status, 0, a.out); assert.ok(a.stdout.includes(want), a.out);
    const b = slotIn(p, p.tmp, 'dev1', '--wc', 'wc-1'); assert.equal(b.status, 0, b.out); assert.ok(b.stdout.includes(want), b.out);
    const c = slotIn(p, path.join(p.wcs['wc-1'], 'crates'), 'dev1'); assert.equal(c.status, 0, c.out); assert.ok(c.stdout.includes(want), `a sub-folder of the copy: ${c.out}`);
  } finally { p.done(); }
});

for (const [what, how] of [['by cwd', 'cwd'], ['by --wc name', 'wc'], ['by --wc path', 'path']]) {
  test(`slot in an unclaimed copy (${what}) → refused naming the copy, command not run`, () => {
    const p = claimed();
    try {
      const r = how === 'cwd' ? slotIn(p, p.wcs['wc-3'], 'dev1') : slotIn(p, p.tmp, 'dev1', '--wc', how === 'wc' ? 'wc-3' : p.wcs['wc-3']);
      assert.notEqual(r.status, 0, r.out); assert.match(r.out, /wc-3/); ranNot(r);
    } finally { p.done(); }
  });
  test(`slot in another holder's copy (${what}) → refused naming the copy and its holder, command not run`, () => {
    const p = claimed();
    try {
      const r = how === 'cwd' ? slotIn(p, p.wcs['wc-2'], 'dev1') : slotIn(p, p.tmp, 'dev1', '--wc', how === 'wc' ? 'wc-2' : p.wcs['wc-2']);
      assert.notEqual(r.status, 0, r.out); assert.match(r.out, /wc-2/); assert.match(r.out, /dev2/); ranNot(r);
    } finally { p.done(); }
  });
}

test('slot through a link into the pool → judged as the copy it points to (R5)', () => {
  const p = claimed();
  try {
    const other = path.join(p.tmp, 'link-other'); fs.symlinkSync(p.wcs['wc-2'], other);
    const mine = path.join(p.tmp, 'link-mine'); fs.symlinkSync(p.wcs['wc-1'], mine);
    const r = slotIn(p, p.tmp, 'dev1', '--wc', other); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /dev2/); ranNot(r);
    const s = slotIn(p, p.tmp, 'dev1', '--wc', mine); assert.equal(s.status, 0, s.out);
    assert.ok(s.stdout.includes(`wc=[${path.join(p.tmp, 'pool', 'wc-1')}]`), s.out);
  } finally { p.done(); }
});

test('slot outside the pool → runs unchanged, no TEAM_WC or TEAM_HOLDER', () => {
  const p = claimed();
  try {
    const r = slotIn(p, p.tmp, 'dev4'); assert.equal(r.status, 0, r.out); assert.ok(r.stdout.includes('wc=[] holder=[]'), r.out);
  } finally { p.done(); }
});

test('slot in a pool copy with the store unreadable → refused, command not run', () => {
  const p = claimed();
  try {
    fs.writeFileSync(p.stateFile, '{not json');
    const r = slotIn(p, p.wcs['wc-1'], 'dev1'); assert.notEqual(r.status, 0, r.out); ranNot(r);
  } finally { p.done(); }
});

// ================================================================ 4b. guard: scratch scripts that name a copy
function guardProject() {
  const p = project([]);
  const pool = path.join(p.tmp, 'pool');
  const script = (agent, name, text, mode = 0o644) => { const f = path.join(p.scratchDir(agent), name); fs.writeFileSync(f, text); fs.chmodSync(f, mode); return f; };
  return { ...p, pool, script, g: (cmd) => guard(cmd, p.tmp) };
}

const NAMING = [
  ['the literal pool path', (pool) => `#!/bin/sh\ncd ${pool}/wc-2 && cargo test\n`],
  ['the literal pool path, quoted', (pool) => `#!/bin/sh\ncd "${pool}/wc-2" && cargo test\n`],
  ['the literal pool path in a git -C', (pool) => `git -C ${pool}/wc-3 status\n`],
  ['cd ../wc-2', () => '#!/bin/sh\ncd ../wc-2 && cargo test\n'],
  ['-C with a wc-<n> segment', () => 'git -C ../product/pool/wc-4 log -1\n'],
  ['--manifest-path with a wc-<n> segment', () => 'cargo test --manifest-path ../pool/wc-1/Cargo.toml\n'],
  ['a node script with the literal pool path', (pool) => `process.chdir('${pool}/wc-2');\n`],
];
for (const [what, text] of NAMING) {
  test(`guard: running a scratch script that names a copy (${what}) is refused, by bash/sh/node/python3 and direct`, () => {
    const p = guardProject();
    try {
      const f = p.script('dev1', 'run.sh', text(p.pool), 0o755);
      for (const cmd of [`bash ${f}`, `sh ${f}`, `node ${f}`, `python3 ${f}`, f, `"${f}"`, `bash "${f}" extra`, `cd /tmp && bash ${f}`]) {
        const why = p.g(cmd); assert.ok(why, `should block: ${cmd}`); assert.match(why, /TEAM_WC|\$1/, `says how: ${cmd} → ${why}`);
      }
    } finally { p.done(); }
  });
}

test('guard: a script under another agent\'s scratch folder that names a copy is refused too', () => {
  const p = guardProject();
  try { const f = p.script('dev3', 'x.sh', `cd ${p.pool}/wc-2\n`); assert.ok(p.g(`bash ${f}`), 'blocked'); } finally { p.done(); }
});

test('guard: a clean scratch script (TEAM_WC or $1), a copy only in a comment, a non-run use, a missing script → pass', () => {
  const p = guardProject();
  try {
    const a = p.script('dev1', 'a.sh', '#!/bin/sh\ncd "$TEAM_WC" && cargo test\n');
    const b = p.script('dev1', 'b.sh', '#!/bin/sh\ncd "$1" && cargo test\n');
    const c = p.script('dev1', 'c.sh', '#!/bin/sh\n# written for the wc-2 case\ncd "$1"\n');
    const named = p.script('dev1', 'n.sh', `cd ${p.pool}/wc-2\n`);
    for (const cmd of [`bash ${a}`, `sh ${b} ${p.pool}/wc-1`, `bash ${c}`, `cat ${named}`, `bash ${path.dirname(a)}/missing.sh`]) {
      assert.equal(p.g(cmd), null, `should pass: ${cmd}`);
    }
  } finally { p.done(); }
});

test('guard: a scratch script over 256 KB is blocked with the reason', () => {
  const p = guardProject();
  try {
    const f = p.script('dev1', 'big.sh', `#!/bin/sh\ncd "$1"\n${'# padding\n'.repeat(30_000)}`);
    const why = p.g(`bash ${f}`); assert.ok(why, 'blocked'); assert.match(why, /256|KB|large|big/i, why);
  } finally { p.done(); }
});

test('guard: a scratch script that cannot be read is blocked with the reason', { skip: process.getuid?.() === 0 && 'root reads every file' }, () => {
  const p = guardProject();
  try {
    const f = p.script('dev1', 'locked.sh', '#!/bin/sh\ncd "$1"\n', 0o000);
    const why = p.g(`bash ${f}`); assert.ok(why, 'blocked'); assert.match(why, /read/i, why);
  } finally { p.done(); }
});

test('guard: the hook process exits 2 on running a scratch script that names a copy', () => {
  const p = guardProject();
  try {
    const f = p.script('dev1', 'run.sh', `cd ${p.pool}/wc-2\n`);
    const r = spawnSync(process.execPath, [path.join(p.tmp, 'tools', 'hooks', 'guard-bash.mjs')], { input: JSON.stringify({ tool_input: { command: `bash ${f}` } }), encoding: 'utf8' });
    assert.equal(r.status, 2, r.stderr);
  } finally { p.done(); }
});

// ================================================================ 4c. doctor lists scratch files that name a copy
test('doctor lists a scratch file that names a copy (one line, its path), not a clean one; deletes nothing (R7)', () => {
  const p = guardProject();
  try {
    const bad = p.script('dev1', 'run.sh', `cd ${p.pool}/wc-2 && cargo test\n`);
    const bad2 = p.script('dev3', 'x.sh', 'cargo test --manifest-path ../wc-4/Cargo.toml\n');
    const ok = p.script('dev1', 'ok.sh', 'cd "$TEAM_WC" && cargo test\n');
    const out = p.team('doctor').out;
    for (const f of [bad, bad2]) assert.equal(out.split('\n').filter((l) => l.includes(f)).length, 1, `lists ${f}: ${out}`);
    assert.ok(!out.includes(ok), `clean script not listed: ${out}`);
    for (const f of [bad, bad2, ok]) assert.ok(fs.existsSync(f), 'nothing deleted');
  } finally { p.done(); }
});

// ================================================================ added by the builder after review round 1 (T-341)
// An old row (in-progress, no tester) skips item 2 checks on set, except a set that names the tester (D-085 2a).
for (const [what, val, bad] of [['the reviewer', 'dev3', 'dev3'], ['the owner in another letter case', 'DEV1', 'dev1'], ['an unknown name', 'dev9', 'dev9']]) {
  test(`old in-progress row without a tester: task set tester= ${what} → refused naming it, nothing written`, () => {
    const p = project([IMP]);
    try {
      const before = p.tasksText();
      const r = p.team('task', 'set', 'T-010', `tester=${val}`, '--by', 'coordinator');
      assert.notEqual(r.status, 0, r.out); assert.match(r.out, new RegExp(bad, 'i')); assert.equal(p.tasksText(), before);
    } finally { p.done(); }
  });
}

test('old in-progress row without a tester: task set tester= a third agent → written, then only that tester\'s TESTS counts', () => {
  const p = project([IMP]);
  try {
    const s = p.team('task', 'set', 'T-010', 'tester=dev2', '--by', 'coordinator'); assert.equal(s.status, 0, s.out);
    assert.equal(p.row('T-010').tester, 'dev2');
    assert.equal(p.team('note', 'T-010', '--by', 'dev3', '--kind', 'tests', 'Tests first.\nRed: 3 red on base').status, 0);
    const r = toReview(p); assert.notEqual(r.status, 0, r.out); assert.equal(p.row('T-010').status, 'in-progress');
  } finally { p.done(); }
});

// Departure (a): an absolute cd/-C/--manifest-path is judged by this project's pool folder, not by its wc-<n> segment.
test('guard: a scratch script whose absolute cd/-C/--manifest-path has a wc-<n> segment outside this pool → pass', () => {
  const p = guardProject();
  try {
    const other = path.join(p.tmp, 'elsewhere', 'pool');
    const f = p.script('dev1', 'other.sh', `cd ${other}/wc-2 && cargo test\ngit -C /srv/product/pool/wc-3 status\ncargo test --manifest-path ${other}/wc-1/Cargo.toml\n`);
    assert.equal(p.g(`bash ${f}`), null);
    const g = p.script('dev1', 'this.sh', `git -C ${p.pool}/wc-3 status\n`); assert.ok(p.g(`bash ${g}`), 'this pool, absolute → blocked');
  } finally { p.done(); }
});

test('guard: a runner given by its full path (/usr/bin/bash, /bin/sh, /usr/bin/node, /usr/local/bin/python3) is judged like the bare name', () => {
  const p = guardProject();
  try {
    const f = p.script('dev1', 'run.sh', `cd ${p.pool}/wc-2 && cargo test\n`);
    for (const r of ['/usr/bin/bash', '/bin/sh', '/usr/bin/node', '/usr/local/bin/python3']) assert.ok(p.g(`${r} ${f}`), `should block: ${r} ${f}`);
    const ok = p.script('dev1', 'ok.sh', '#!/bin/sh\ncd "$TEAM_WC"\n'); assert.equal(p.g(`/usr/bin/bash ${ok}`), null);
  } finally { p.done(); }
});

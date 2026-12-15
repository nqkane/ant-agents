// T-370 (D-091 a): a tests-first waiver needs a basis and can be cleared. Written before the build by the test writer
// (D-017 A4, D-085), from D-091's decision, failure modes and test strategy and the CLI surface only. Hermetic (D-089):
// each test lays a fixture planning folder with fixturePlan and runs its copied tool; nothing reads the live tracking.
//   - `task set T tests=waived:(D|OD)-NNN --by coordinator` needs a basis: for D-NNN, tracking/approvals/D-NNN.md holds
//     the literal `waived:D-NNN`; for OD-NNN, the `## OD-NNN` entry of tracking/owner-decisions.md holds `waived:OD-NNN`.
//     No basis = refused, nothing written, a waivers log row {refused:true}. Success prints the matching line(s); the
//     first (≤200 chars) goes into the waiver note and the log row.
//   - `team waiver clear T --by coordinator --why "<text>"`: coordinator only, --why not empty, only at to-do,
//     in-progress, changes-requested, paused, rework; past to-do it needs a tester on the row or --tester devK (checked
//     pairwise with owner and reviewer). Removes `tests`, logs {clear:true, was, why}, writes a WAIVER note block.
//   - `team doctor` lists waivers already on rows that have no basis once, as a notice.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   W1 An OD entry is a `## OD-NNN ...` block up to the next `## ` line (the format owner-decisions.md states).
//   W2 A basis file that cannot be read as a file (here: a directory at the path) is no basis.
//   W3 The waiver note's line is the first matching line of the basis, cut to at most 200 characters.
//   W4 A refused set or clear exits non-zero and leaves tasks.jsonl byte-equal; a refused clear writes no note block.
//   W5 The waivers log rows are JSON lines in state/logs/waivers.jsonl (as today); field names beyond D-091's are free.
//   W6 (D-091 A1) Whole id: the literal is `waived:D-050` not followed by a digit; `waived:D-0500` is no basis for D-050,
//      `waived:D-079 A7` (the house form) is one for D-079. Same for OD.
// Not tested here: two concurrent `task set`/`waiver clear` on one row (the exclusive section).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixturePlan } from './helpers/plan.mjs';

const LONG = `Row 4 tests: \`waived:D-050\`, the red is in T-300's note; ${'x'.repeat(260)} END-OF-LONG-LINE`;
const D050 = `# D-050: fixture design\nVerdict: APPROVED\n## Rows\n- Row 4: \`tests=waived:D-050\` (the red tests are T-300's; note shows them red).\n- ${LONG}\n`;
const OD_ENTRIES = `\n## OD-031 Fixture waiver\nStatus: decided 2026-12-08\nThe owner waives tests first for the fixture row: waived:OD-031 (owner, 2026-12-08).\n\n## OD-032 Fixture without the literal\nStatus: decided 2026-12-08\nA decision that waives nothing. It mentions waived:OD-033 only.\n\n## OD-033 Fixture neighbour\nStatus: decided 2026-12-08\nNo literal here.\n`;

function project(tasks, { approvals = { 'D-050.md': D050, 'D-051.md': '# D-051: no waiver literal here\nVerdict: APPROVED\nTests first as usual; waived: nothing.\n' }, ods = OD_ENTRIES } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't370w-')));
  fixturePlan(tmp);
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { developers: 4, remote: 'remote.git', pool: { ...cfg.pool, dir: 'pool', copies: [] }, cargo: { jobs: 2, configRoots: [] } });
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const tf = path.join(tmp, 'tracking', 'tasks.jsonl');
  fs.writeFileSync(tf, tasks.map((t) => JSON.stringify({ tier: 2, path: 'full', kind: 'improvement', area: '', title: 'tool work', owner: 'dev1', reviewer: 'dev2', status: 'to-do', ...t })).join('\n') + '\n');
  const ad = path.join(tmp, 'tracking', 'approvals'); fs.mkdirSync(ad, { recursive: true });
  for (const [f, c] of Object.entries(approvals)) { if (c === null) fs.mkdirSync(path.join(ad, f)); else fs.writeFileSync(path.join(ad, f), c); }
  fs.appendFileSync(path.join(tmp, 'tracking', 'owner-decisions.md'), ods);
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'state', 'store'), TEAM_WAIT_POLL_MS: '100' };
  const team = (...a) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const tasksText = () => fs.readFileSync(tf, 'utf8');
  const row = (id) => tasksText().split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((t) => t.id === id);
  const note = (id) => { const f = path.join(tmp, 'tracking', 'notes', `${id}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  const readLog = (name) => { const f = path.join(tmp, 'state', 'logs', `${name}.jsonl`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  return { tmp, team, row, tasksText, note, readLog, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}
const waive = (p, id, value, by = 'coordinator') => p.team('task', 'set', id, `tests=${value}`, ...(by ? ['--by', by] : []));
const clear = (p, id, ...a) => p.team('waiver', 'clear', id, ...a);
// A refused command leaves the task list and the note as they were (W4).
function assertRefused(p, id, run, what) {
  const before = p.tasksText(); const noteBefore = p.note(id);
  const r = run(); assert.notEqual(r.status, 0, `${what}: should be refused: ${r.out}`);
  assert.equal(p.tasksText(), before, `${what}: nothing written to the task list`);
  assert.equal(p.note(id), noteBefore, `${what}: no note block`);
  return r;
}

// ================================================================ (a) a waiver needs a basis

test('waiver basis: a D file holding the literal → set; the matching line is printed, in the note and in the log row', () => {
  const p = project([{ id: 'T-010' }]);
  try {
    const r = waive(p, 'T-010', 'waived:D-050'); assert.equal(r.status, 0, r.out);
    assert.equal(p.row('T-010').tests, 'waived:D-050');
    assert.match(r.stdout, /Row 4: `tests=waived:D-050`/, 'prints the matching line');
    assert.match(p.note('T-010'), /· WAIVER\n[\s\S]*Row 4: `tests=waived:D-050`/, 'the first matching line is in the waiver note');
    const set = p.readLog('waivers').filter((x) => x.task === 'T-010' && !x.refused && !x.clear);
    assert.equal(set.length, 1, JSON.stringify(p.readLog('waivers')));
    assert.match(JSON.stringify(set[0]), /Row 4: `tests=waived:D-050`/, 'the log row carries the line');
  } finally { p.done(); }
});

test('waiver basis: the note line is the first match, at most 200 characters (W3)', () => {
  const p = project([{ id: 'T-010' }], { approvals: { 'D-050.md': `# D-050\n- ${LONG}\n- second: waived:D-050 here\n` } });
  try {
    const r = waive(p, 'T-010', 'waived:D-050'); assert.equal(r.status, 0, r.out);
    const n = p.note('T-010');
    assert.match(n, /Row 4 tests: `waived:D-050`, the red is in T-300's note/, 'the first matching line, not the second');
    assert.doesNotMatch(n, /END-OF-LONG-LINE/, 'cut at 200 characters');
    assert.doesNotMatch(n, /second: waived:D-050 here/, 'only the first line goes into the note');
    // the line's text before the x's is 57 characters (59 with the bullet): a 200-character cut keeps 141..143 x's
    const keep = 200 - LONG.indexOf('x'.repeat(10));
    const xs = /x{100,}/.exec(n); assert.ok(xs && xs[0].length <= keep, `no more than 200 characters of the line: ${xs?.[0].length} x's, at most ${keep}`);
  } finally { p.done(); }
});

test('waiver basis: a D file without the literal, a missing D file, an unreadable one → refused, nothing written, logged {refused:true}', () => {
  const p = project([{ id: 'T-010' }], { approvals: { 'D-050.md': D050, 'D-051.md': '# D-051\nwaived: none. waived:D-05 is not it either.\n', 'D-052.md': null } });
  try {
    for (const [v, why] of [['waived:D-051', 'file exists, no literal'], ['waived:D-077', 'no file'], ['waived:D-052', 'a directory, not a readable file (W2)']]) {
      assertRefused(p, 'T-010', () => waive(p, 'T-010', v), why);
      assert.equal(p.row('T-010').tests, undefined, why);
    }
    const refused = p.readLog('waivers').filter((x) => x.refused === true);
    assert.equal(refused.length, 3, `one refused row per attempt: ${JSON.stringify(p.readLog('waivers'))}`);
    assert.ok(refused.every((x) => x.task === 'T-010'), 'each names the task');
  } finally { p.done(); }
});

test('waiver basis: waived:OD-NNN with the literal in its own entry → set (refused as a bad value today)', () => {
  const p = project([{ id: 'T-010' }]);
  try {
    const r = waive(p, 'T-010', 'waived:OD-031'); assert.equal(r.status, 0, r.out);
    assert.equal(p.row('T-010').tests, 'waived:OD-031');
    assert.match(r.stdout, /waived:OD-031 \(owner, 2026-12-08\)/, 'prints the matching line');
    assert.match(p.note('T-010'), /· WAIVER\n[\s\S]*waived:OD-031 \(owner/, 'line in the note');
  } finally { p.done(); }
});

test('waiver basis: an OD whose own entry lacks the literal (even if another entry has it), or no OD entry → refused (W1)', () => {
  const p = project([{ id: 'T-010' }]);
  try {
    for (const [v, why] of [['waived:OD-033', 'literal sits in OD-032, not OD-033'], ['waived:OD-032', 'entry without its own literal'], ['waived:OD-099', 'no entry']]) {
      assertRefused(p, 'T-010', () => waive(p, 'T-010', v), why);
    }
    assert.equal(p.readLog('waivers').filter((x) => x.refused === true).length, 3);
  } finally { p.done(); }
});

test('waiver basis: whole id: waived:D-0500 / waived:OD-0500 are no basis for D-050 / OD-050; the house form `waived:D-079 A7` is (W6, D-091 A1)', () => {
  const ods = '\n## OD-050 Fixture longer id only\nStatus: decided 2026-12-08\nOnly a longer id: waived:OD-0500 (owner).\n\n## OD-051 Fixture amendment form\nStatus: decided 2026-12-08\nwaived:OD-051 A2 (owner, 2026-12-08).\n';
  const p = project([{ id: 'T-010' }, { id: 'T-011' }, { id: 'T-012' }], { approvals: {
    'D-050.md': '# D-050\n- Row 9: `tests=waived:D-0500` (a longer id only).\n',
    'D-079.md': '# D-079\n## Amendment A7\n- Row 2: `tests=waived:D-079 A7`, the red tests are in T-300.\n' }, ods });
  try {
    for (const [v, why] of [['waived:D-050', 'only waived:D-0500 in D-050.md'], ['waived:OD-050', 'only waived:OD-0500 in the OD-050 entry']]) {
      assertRefused(p, 'T-010', () => waive(p, 'T-010', v), why);
      assert.equal(p.row('T-010').tests, undefined, why);
    }
    assert.equal(p.readLog('waivers').filter((x) => x.refused === true).length, 2, JSON.stringify(p.readLog('waivers')));
    const d = waive(p, 'T-011', 'waived:D-079'); assert.equal(d.status, 0, d.out); assert.equal(p.row('T-011').tests, 'waived:D-079');
    assert.match(d.stdout, /waived:D-079 A7/, 'the amendment line is the basis');
    const o = waive(p, 'T-012', 'waived:OD-051'); assert.equal(o.status, 0, o.out); assert.equal(p.row('T-012').tests, 'waived:OD-051');
  } finally { p.done(); }
});

test('waiver values: only waived:D-NNN or waived:OD-NNN (3+ digits); any other value refused and the message names waiver clear', () => {
  const p = project([{ id: 'T-010' }]);
  try {
    for (const v of ['waived:X-22', 'waived:D-50', 'waived:OD-31', 'waived:', 'waived', 'waived:OD-031x', 'yes', 'none']) {
      assertRefused(p, 'T-010', () => waive(p, 'T-010', v), v);
    }
    const r = waive(p, 'T-010', ''); assert.notEqual(r.status, 0, 'empty value (the old way to clear)');
    assert.match(r.out, /waiver clear/, 'an empty value names `team waiver clear`');
    assert.equal(p.row('T-010').tests, undefined);
  } finally { p.done(); }
});

test('waiver basis: still coordinator only, even with a basis', () => {
  const p = project([{ id: 'T-010' }]);
  try {
    for (const by of ['dev1', 'dev3', '']) assertRefused(p, 'T-010', () => waive(p, 'T-010', 'waived:D-050', by), `by "${by}"`);
  } finally { p.done(); }
});

test('waiver basis: an OD waiver lifts the tester for tests first like a D one (one constant for every reader)', () => {
  const p = project([{ id: 'T-010', status: 'in-progress' }]);
  try {
    const before = p.team('task', 'set', 'T-010', 'status=in-review', '--by', 'coordinator'); assert.notEqual(before.status, 0, 'no TESTS, no waiver: refused');
    assert.equal(waive(p, 'T-010', 'waived:OD-031').status, 0);
    const r = p.team('task', 'set', 'T-010', 'status=in-review', '--by', 'coordinator'); assert.equal(r.status, 0, r.out);
    assert.equal(p.row('T-010').status, 'in-review');
  } finally { p.done(); }
  const q = project([{ id: 'T-011' }]);
  try { // a to-do row with an OD waiver starts with owner and reviewer only (peopleProblem reads the same constant)
    assert.equal(waive(q, 'T-011', 'waived:OD-031').status, 0);
    const r = q.team('task', 'set', 'T-011', 'status=in-progress', '--by', 'coordinator'); assert.equal(r.status, 0, r.out);
  } finally { q.done(); }
});

// ================================================================ waiver clear

test('waiver clear: on a to-do row → tests removed, logged {clear:true, was, why}, a WAIVER note block with the why', () => {
  const p = project([{ id: 'T-010', tests: 'waived:D-050' }]);
  try {
    const r = clear(p, 'T-010', '--by', 'coordinator', '--why', 'the tester is free after all'); assert.equal(r.status, 0, r.out);
    assert.equal(p.row('T-010').tests, undefined, 'tests removed');
    assert.equal(p.row('T-010').status, 'to-do', 'status untouched');
    const c = p.readLog('waivers').filter((x) => x.clear === true);
    assert.equal(c.length, 1, JSON.stringify(p.readLog('waivers')));
    assert.equal(c[0].was, 'waived:D-050'); assert.equal(c[0].why, 'the tester is free after all'); assert.equal(c[0].task, 'T-010');
    assert.match(p.note('T-010'), /· WAIVER\n[\s\S]*the tester is free after all/);
  } finally { p.done(); }
});

test('waiver clear: only the coordinator, only with a non-empty --why', () => {
  const p = project([{ id: 'T-010', tests: 'waived:D-050' }]);
  try {
    for (const [a, why] of [[['--by', 'dev1', '--why', 'x'], 'the owner'], [['--by', 'dev3', '--why', 'x'], 'a developer'], [['--why', 'x'], 'no --by'],
      [['--by', 'coordinator'], 'no --why'], [['--by', 'coordinator', '--why', ''], 'empty --why'], [['--by', 'coordinator', '--why', '   '], 'blank --why']]) {
      assertRefused(p, 'T-010', () => clear(p, 'T-010', ...a), why);
      assert.equal(p.row('T-010').tests, 'waived:D-050', why);
    }
    assert.equal(p.readLog('waivers').filter((x) => x.clear).length, 0, 'no clear logged');
  } finally { p.done(); }
});

test('waiver clear: refused once the waiver has been used (in-review or later); the waiver stays', () => {
  for (const st of ['in-review', 'approved', 'merged', 'qa-passed', 'accepted', 'done']) {
    const p = project([{ id: 'T-010', tests: 'waived:D-050', status: st, tester: '' }]);
    try {
      const r = assertRefused(p, 'T-010', () => clear(p, 'T-010', '--by', 'coordinator', '--why', 'x', '--tester', 'dev3'), st);
      assert.match(r.out, /escalat|in-review|used/i, `${st}: says why`);
      assert.equal(p.row('T-010').tests, 'waived:D-050', st);
    } finally { p.done(); }
  }
});

test('waiver clear: past to-do with no tester on the row → refused without --tester; --tester devK sets it in the same command', () => {
  const p = project([{ id: 'T-010', tests: 'waived:D-050', status: 'in-progress' }]);
  try {
    const r = assertRefused(p, 'T-010', () => clear(p, 'T-010', '--by', 'coordinator', '--why', 'tester found'), 'no tester');
    assert.match(r.out, /tester/, 'names the tester');
    assert.equal(p.row('T-010').tests, 'waived:D-050');
    const ok = clear(p, 'T-010', '--by', 'coordinator', '--why', 'tester found', '--tester', 'dev3'); assert.equal(ok.status, 0, ok.out);
    assert.equal(p.row('T-010').tests, undefined); assert.equal(p.row('T-010').tester, 'dev3');
    // the cleared row is no "old row": tests first by the tester now applies (D-085 hole closed)
    assert.notEqual(p.team('task', 'set', 'T-010', 'status=in-review', '--by', 'coordinator').status, 0, 'no TESTS yet: refused');
    assert.equal(p.team('note', 'T-010', '--by', 'dev4', '--kind', 'tests', 'not the tester.\nRed: 2 red on base').status, 0);
    assert.notEqual(p.team('task', 'set', 'T-010', 'status=in-review', '--by', 'coordinator').status, 0, 'TESTS by someone who is not the tester do not count');
    assert.equal(p.team('note', 'T-010', '--by', 'dev3', '--kind', 'tests', 'tests first.\nRed: 2 red on base').status, 0);
    const r2 = p.team('task', 'set', 'T-010', 'status=in-review', '--by', 'coordinator'); assert.equal(r2.status, 0, r2.out);
  } finally { p.done(); }
});

test('waiver clear: --tester is checked pairwise and must be a configured agent; nothing written on refusal', () => {
  const p = project([{ id: 'T-010', tests: 'waived:D-050', status: 'in-progress' }]);
  try {
    for (const t of ['dev1', 'DEV1', 'dev2', 'Dev2 ', 'bob', 'dev9']) {
      assertRefused(p, 'T-010', () => clear(p, 'T-010', '--by', 'coordinator', '--why', 'x', '--tester', t), `--tester "${t}"`);
      assert.equal(p.row('T-010').tests, 'waived:D-050'); assert.ok(!p.row('T-010').tester, `--tester "${t}": no tester written`);
    }
  } finally { p.done(); }
});

test('waiver clear: every open status is allowed; past to-do a tester already on the row is enough', () => {
  for (const st of ['to-do', 'in-progress', 'changes-requested', 'paused', 'rework']) {
    const p = project([{ id: 'T-010', tests: 'waived:D-050', status: st, tester: 'dev3' }]);
    try {
      const r = clear(p, 'T-010', '--by', 'coordinator', '--why', 'x'); assert.equal(r.status, 0, `${st}: ${r.out}`);
      assert.equal(p.row('T-010').tests, undefined, st); assert.equal(p.row('T-010').status, st, `${st}: status untouched`);
    } finally { p.done(); }
  }
});

// ================================================================ doctor notice

test('doctor: waivers already on rows without a basis are listed once as a notice, rows with a basis are not', () => {
  const p = project([{ id: 'T-020', tests: 'waived:D-077', status: 'in-progress' }, { id: 'T-021', tests: 'waived:D-050', status: 'in-progress' },
    { id: 'T-022', tests: 'waived:OD-032', status: 'paused' }, { id: 'T-023', tests: 'waived:OD-031', status: 'paused' }]);
  try {
    const r = p.team('doctor'); assert.equal(r.status, 0, r.out);
    const ls = r.out.split('\n').filter((l) => /waivers without a basis/.test(l));
    assert.equal(ls.length, 1, `one line: ${r.out}`);
    assert.match(ls[0], /T-020/); assert.match(ls[0], /T-022/);
    assert.doesNotMatch(ls[0], /T-021|T-023/, 'rows with a basis are not listed');
    assert.equal(p.row('T-020').tests, 'waived:D-077', 'not re-judged: the waiver stays');
  } finally { p.done(); }
});

// T-414 (D-101 items 1-3; retro 2026-12-09 R3/R7/R8, OD-031): written before the build by the test writer (D-017 A4,
// D-085), from D-101's items, failure modes and test strategy and the CLI surface only (`task add|set|show`, `note`,
// `land`). Hermetic (D-089): helpers/project.mjs lays a fixture planning folder, a temp product remote and pool copies.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   E1 `task add` with an area of kind integration, tier 2, path full and no --tester writes tests=waived:OD-031 with the
//      same waivers-log row and WAIVER note body a hand waiver (`task set tests=waived:OD-031 --by coordinator`) writes
//      (compared field by field and body by body). Path light, tier < 2, another area kind, or --tester X: no waiver.
//      A queue row (no people) gets the waiver too (the rule names only the tester).
//   E2 On a row whose tests are waived:OD-031, a review note whose first line is `Result: approved` is refused (exit
//      ≠ 0, note not written, status unchanged) unless a line of it starts `Mutation:` followed by non-blank text.
//      `Result: changes-requested` needs none; another waiver (waived:D-NNN) or no waiver needs none.
//   C1 `coauthors` is a list of agent names on the row (read here as a JSON array or a comma string; a row without it =
//      empty). `task set owner=X` on a row past to-do whose old owner is a different (any letter case), non-empty agent
//      appends the old owner once (case-insensitive). The refusals name "<name> built part of <id> (co-author)" and
//      exit ≠ 0 leaving row, note and remote as they were.
//   C2 Removal: `task set <id> coauthors=<names> --by coordinator --why "<text>"`; the why is written to a state/logs file.
//      Anyone else, no --why or a blank one: refused, row unchanged.
//   C3 `task show` prints a line holding the word co-author(s) and each name.
//   R3 (item 3, text only) `land` of a changes-requested row: exit 1 as today, the new text. A `Result: approved` review
//      note on a changes-requested row: as today (exit 0, note written, status unchanged) and the output carries the
//      new text (the next step), so the reviewer is told instead of being silently ignored.
// Not tested: two concurrent `task set owner=` on one row; a note write failure during `task add` (the transaction);
// `task set status=approved` on a waived:OD-031 row (D-101 names the review note only; reviewer probes it);
// what `task add` does when the OD-031 entry is missing from tracking/owner-decisions.md (it is archived on live: see
// the TESTS note).
import test from 'node:test';
import assert from 'node:assert/strict';
import { project } from './helpers/project.mjs';

const list = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean);
const lower = (xs) => xs.map((x) => x.toLowerCase());
const review = (p, id, by, text) => p.team('note', id, '--by', by, '--kind', 'review', text);
const blocks = (n) => n.split(/\n(?=### )/).slice(1);
const body = (b) => b.slice(b.indexOf('\n') + 1).trim();
function assertRefusedClean(p, id, r, what) {
  assert.notEqual(r.status, 0, `${what}: refused\n${r.out}`);
}
// A refused command leaves the task list and the note byte-equal.
function refusedNoTrace(p, id, run, what) {
  const before = p.tasksText(); const noteBefore = p.note(id);
  const r = run(); assertRefusedClean(p, id, r, what);
  assert.equal(p.tasksText(), before, `${what}: task list unchanged`);
  assert.equal(p.note(id), noteBefore, `${what}: note unchanged`);
  return r;
}

// ================================================================ item 1: E2E rows default to OD-031 (R3)

const addE2E = (p, ...a) => p.team('task', 'add', '--title', 'integration: e2e row', '--story', 'S', '--area', 'integration', ...a);

test('E1 task add: integration, tier 2 full, no --tester → tests=waived:OD-031, log row and WAIVER note exactly as a hand waiver writes them', () => {
  const p = project([{ id: 'T-001', area: 'integration', tier: 2, path: 'full', status: 'to-do', owner: 'dev1', reviewer: 'dev2', tester: 'dev3' }]);
  try {
    const r = addE2E(p, '--tier', '2', '--owner', 'dev1', '--reviewer', 'dev2'); assert.equal(r.status, 0, r.out);
    const t = p.row('T-002'); assert.ok(t, r.out);
    assert.equal(t.tests, 'waived:OD-031', JSON.stringify(t));
    assert.ok(!String(t.tester ?? '').trim(), 'no tester');
    assert.equal(t.tier, 2); assert.equal(t.path, 'full');
    const added = p.readLog('waivers').filter((x) => x.task === 'T-002');
    assert.equal(added.length, 1, JSON.stringify(p.readLog('waivers')));
    assert.equal(added[0].tests, 'waived:OD-031'); assert.ok(!added[0].refused && !added[0].clear);
    assert.match(String(added[0].basis), /tests=waived:OD-031/, 'the basis line from the OD-031 entry');
    const wb = blocks(p.note('T-002')).filter((b) => /· WAIVER\n/.test(b));
    assert.equal(wb.length, 1, p.note('T-002'));
    // the hand waiver on T-001 (same value): the same log fields and the same note body (one mechanism, D-101 item 1)
    const ok = p.team('task', 'set', 'T-001', 'tests=waived:OD-031', '--by', 'coordinator'); assert.equal(ok.status, 0, ok.out);
    const hand = p.readLog('waivers').filter((x) => x.task === 'T-001');
    assert.equal(hand.length, 1);
    const strip = (x) => { const { at, task, ...rest } = x; return rest; };
    assert.deepEqual(strip(added[0]), strip(hand[0]), 'the log row as a hand waiver writes it');
    const hb = blocks(p.note('T-001')).filter((b) => /· WAIVER\n/.test(b));
    assert.equal(body(wb[0]), body(hb[0]), 'the note body as a hand waiver writes it');
  } finally { p.done(); }
});

test('E1 task add: integration queue row (no people), tier 2 full → waived:OD-031 too; owner and reviewer later start it without a tester', () => {
  const p = project([]);
  try {
    const r = addE2E(p, '--tier', '2'); assert.equal(r.status, 0, r.out);
    const id = p.rows().at(-1).id;
    assert.equal(p.row(id).tests, 'waived:OD-031');
    const s = p.team('task', 'set', id, 'owner=qa', 'reviewer=dev2', 'status=in-progress', '--by', 'coordinator'); assert.equal(s.status, 0, s.out);
  } finally { p.done(); }
});

test('E1 task add: with --tester X → no waiver, no waivers log row, no WAIVER note (three people as today)', () => {
  const p = project([]);
  try {
    const r = addE2E(p, '--tier', '2', '--owner', 'dev1', '--reviewer', 'dev2', '--tester', 'dev3'); assert.equal(r.status, 0, r.out);
    const t = p.rows().at(-1);
    assert.equal(t.tests, undefined, JSON.stringify(t)); assert.equal(t.tester, 'dev3');
    assert.deepEqual(p.readLog('waivers'), []); assert.doesNotMatch(p.note(t.id), /WAIVER/);
  } finally { p.done(); }
});

for (const [what, args] of [
  ['a kernel row (not integration), tier 2 full, no people', ['--area', 'kernel']],
  ['an integration row, tier 2, path light', ['--area', 'integration', '--tier', '2', '--path', 'light']],
  ['an integration row with no --tier (tests/e2e/** computes 0)', ['--area', 'integration']],
  ['an integration row, --tier 1', ['--area', 'integration', '--tier', '1']],
  ['an improvement row with no area, tier 2 full', ['--kind', 'improvement', '--tier', '2']],
]) {
  test(`E1 task add: ${what} → no waiver`, () => {
    const p = project([]);
    try {
      const r = p.team('task', 'add', '--title', 'row', '--story', 'S', ...args); assert.equal(r.status, 0, r.out);
      const t = p.rows().at(-1); assert.equal(t.tests, undefined, JSON.stringify(t));
      assert.deepEqual(p.readLog('waivers'), []); assert.doesNotMatch(p.note(t.id), /WAIVER/);
    } finally { p.done(); }
  });
}

test('E1 task add: a non-integration tier 2 full row naming owner and reviewer only is still refused for the missing tester', () => {
  const p = project([]);
  try {
    const before = p.tasksText();
    const r = p.team('task', 'add', '--title', 'row', '--story', 'S', '--area', 'kernel', '--owner', 'dev1', '--reviewer', 'dev2');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /tester/);
    assert.equal(p.tasksText(), before); assert.deepEqual(p.readLog('waivers'), []);
  } finally { p.done(); }
});

const E2E_REVIEW = { id: 'T-001', area: 'integration', tier: 2, path: 'full', status: 'in-review', owner: 'qa', reviewer: 'dev2', tests: 'waived:OD-031' };

for (const [what, text] of [
  ['no Mutation: line', 'Result: approved\nran: the E2E suite, 4 pass'],
  ['an empty Mutation: line', 'Result: approved\nran: the E2E suite\nMutation:'],
  ['a blank Mutation: line', 'Result: approved\nran: the E2E suite\nMutation:    '],
  ['Mutation only in the middle of a line', 'Result: approved\nran: no Mutation: done'],
]) {
  test(`E2 approve on a waived:OD-031 row with ${what} → refused, nothing written, still in-review`, () => {
    const p = project([E2E_REVIEW]);
    try {
      const r = refusedNoTrace(p, 'T-001', () => review(p, 'T-001', 'dev2', text), what);
      assert.match(r.out, /Mutation:/, `names the missing line: ${r.out}`);
      assert.equal(p.row('T-001').status, 'in-review');
    } finally { p.done(); }
  });
}

test('E2 approve on a waived:OD-031 row with a non-empty Mutation: line → approved', () => {
  const p = project([E2E_REVIEW]);
  try {
    const r = review(p, 'T-001', 'dev2', 'Result: approved\nran: the E2E suite\nMutation: dropped the merge step in commands, the E2E went red; restored, copy clean');
    assert.equal(r.status, 0, r.out); assert.equal(p.row('T-001').status, 'approved');
  } finally { p.done(); }
});

test('E2 no over-refusal: changes-requested on OD-031, approve on a waived:D-NNN row and on an unwaived row need no Mutation: line', () => {
  const p = project([E2E_REVIEW, { ...E2E_REVIEW, id: 'T-002', tests: 'waived:D-050' }, { ...E2E_REVIEW, id: 'T-003', tests: undefined, tester: 'dev3', area: 'kernel' }]);
  try {
    const cr = review(p, 'T-001', 'dev2', 'Result: changes-requested\nthe E2E never fails'); assert.equal(cr.status, 0, cr.out);
    assert.equal(p.row('T-001').status, 'changes-requested');
    for (const id of ['T-002', 'T-003']) {
      const r = review(p, id, 'dev2', 'Result: approved\nran: the suite'); assert.equal(r.status, 0, `${id}: ${r.out}`);
      assert.equal(p.row(id).status, 'approved', id);
    }
  } finally { p.done(); }
});

// ================================================================ item 2: co-authors (R7)

const takeover = (p, id, owner) => p.team('task', 'set', id, `owner=${owner}`, '--by', 'coordinator');

test('C1 takeover past to-do appends the old owner; task show prints the line (C3)', () => {
  for (const st of ['in-progress', 'changes-requested', 'paused', 'in-review']) {
    const p = project([{ id: 'T-001', status: st }]);
    try {
      const r = takeover(p, 'T-001', 'dev3'); assert.equal(r.status, 0, `${st}: ${r.out}`);
      assert.equal(p.row('T-001').owner, 'dev3');
      assert.deepEqual(lower(list(p.row('T-001').coauthors)), ['dev1'], `${st}: ${JSON.stringify(p.row('T-001'))}`);
      const show = p.team('task', 'show', 'T-001'); assert.match(show.stdout, /co-?authors?\b[^\n]*dev1/i, show.stdout);
    } finally { p.done(); }
  }
});

test('C1 no append: a to-do row, an empty old owner, the same agent in another letter case', () => {
  const p = project([{ id: 'T-001', status: 'to-do' }, { id: 'T-002', owner: '' }, { id: 'T-003' }]);
  try {
    assert.equal(takeover(p, 'T-001', 'dev3').status, 0);
    assert.equal(takeover(p, 'T-002', 'dev3').status, 0);
    assert.equal(takeover(p, 'T-003', 'DEV1').status, 0);
    for (const id of ['T-001', 'T-002', 'T-003']) assert.deepEqual(list(p.row(id).coauthors), [], `${id}: ${JSON.stringify(p.row(id))}`);
  } finally { p.done(); }
});

test('C1 owner back and forth: each earlier owner once (any letter case); setting owner back to a co-author is allowed and keeps the list', () => {
  const p = project([{ id: 'T-001' }, { id: 'T-002', owner: 'Dev1', coauthors: ['dev1'] }]);
  try {
    for (const o of ['dev3', 'dev1', 'dev3', 'Dev1']) { const r = takeover(p, 'T-001', o); assert.equal(r.status, 0, `owner=${o}: ${r.out}`); }
    const ca = lower(list(p.row('T-001').coauthors)).sort();
    assert.deepEqual(ca, ['dev1', 'dev3'], JSON.stringify(p.row('T-001')));
    assert.equal(p.row('T-001').owner.toLowerCase(), 'dev1');
    assert.equal(takeover(p, 'T-002', 'dev4').status, 0);
    assert.deepEqual(lower(list(p.row('T-002').coauthors)), ['dev1'], 'Dev1 is dev1: no second entry');
  } finally { p.done(); }
});

test('C1 a co-author cannot review: approve or changes-requested, any letter case; refused with the co-author wording, nothing written', () => {
  const p = project([{ id: 'T-001', status: 'in-review', owner: 'dev3', reviewer: 'dev2', coauthors: ['dev1'] }]);
  try {
    for (const [by, text] of [['dev1', 'Result: approved\nfine'], ['DEV1', 'Result: approved\nfine'], ['dev1', 'Result: changes-requested\nno']]) {
      const r = refusedNoTrace(p, 'T-001', () => review(p, 'T-001', by, text), `${by}: ${text.split('\n')[0]}`);
      assert.match(r.out, /dev1 built part of T-001 \(co-author\)/i, r.out);
      assert.equal(p.row('T-001').status, 'in-review');
    }
    const ok = review(p, 'T-001', 'dev2', 'Result: approved\nfine'); assert.equal(ok.status, 0, ok.out);
    assert.equal(p.row('T-001').status, 'approved', 'the reviewer still approves');
  } finally { p.done(); }
});

test('C1 a takeover recorded by the tool (not by hand) makes the old owner refused at review', () => {
  const p = project([{ id: 'T-001', status: 'in-progress', owner: 'dev1', reviewer: 'dev2' }]);
  try {
    assert.equal(takeover(p, 'T-001', 'dev4').status, 0);
    assert.equal(p.team('task', 'set', 'T-001', 'status=in-review', '--by', 'coordinator').status, 0);
    const r = refusedNoTrace(p, 'T-001', () => review(p, 'T-001', 'dev1', 'Result: approved\nlooks fine'), 'ex-owner review');
    assert.match(r.out, /co-author/);
  } finally { p.done(); }
});

test('C1 status=approved --by a co-author refused (any letter case)', () => {
  const p = project([{ id: 'T-001', status: 'in-review', owner: 'dev3', reviewer: 'dev2', coauthors: ['dev1'] }]);
  try {
    for (const by of ['dev1', 'Dev1']) {
      const r = refusedNoTrace(p, 'T-001', () => p.team('task', 'set', 'T-001', 'status=approved', '--by', by), by);
      assert.match(r.out, /dev1 built part of T-001 \(co-author\)/i, r.out);
    }
  } finally { p.done(); }
});

test('C1 reviewer= or tester= naming a co-author refused (any letter case); another agent is fine', () => {
  const p = project([{ id: 'T-001', status: 'in-progress', owner: 'dev3', reviewer: 'dev2', coauthors: ['dev1'] },
    { id: 'T-002', status: 'in-progress', tier: 2, path: 'full', area: 'kernel', owner: 'dev3', reviewer: 'dev2', tester: 'dev4', coauthors: ['dev1'] }]);
  try {
    for (const v of ['dev1', 'DEV1']) {
      refusedNoTrace(p, 'T-001', () => p.team('task', 'set', 'T-001', `reviewer=${v}`, '--by', 'coordinator'), `reviewer=${v}`);
      refusedNoTrace(p, 'T-002', () => p.team('task', 'set', 'T-002', `tester=${v}`, '--by', 'coordinator'), `tester=${v}`);
    }
    assert.equal(p.row('T-001').reviewer, 'dev2'); assert.equal(p.row('T-002').tester, 'dev4');
    assert.equal(p.team('task', 'set', 'T-001', 'reviewer=dev5', '--by', 'coordinator').status, 0);
    assert.equal(p.team('task', 'set', 'T-002', 'tester=dev5', '--by', 'coordinator').status, 0);
  } finally { p.done(); }
});

test('C1 land --by a co-author refused before anything moves (any letter case); main and the row unchanged', () => {
  const p = project([{ id: 'T-001', status: 'approved', owner: 'dev3', reviewer: 'dev2', coauthors: ['dev1'] }], { copies: ['wca'] });
  try {
    p.work('wca', 'T-001-x', { 'docs/readme.md': 'changed\n' }, { push: true });
    const main = p.mainSha();
    for (const by of ['dev1', 'DEV1']) {
      const r = refusedNoTrace(p, 'T-001', () => p.team('land', 'T-001', '--wc', 'wca', '--by', by), `land --by ${by}`);
      assert.match(r.out, /dev1 built part of T-001 \(co-author\)/i, r.out);
      assert.equal(p.mainSha(), main, 'main unchanged');
    }
    assert.equal(p.row('T-001').status, 'approved');
  } finally { p.done(); }
});

test('C1 old rows without coauthors: no new refusal (reviewer approves, lander lands)', () => {
  const p = project([{ id: 'T-001', status: 'in-review', owner: 'dev3', reviewer: 'dev2' }], { copies: ['wca'] });
  try {
    assert.equal(p.row('T-001').coauthors, undefined);
    const r = review(p, 'T-001', 'dev2', 'Result: approved\nfine'); assert.equal(r.status, 0, r.out);
    p.work('wca', 'T-001-x', { 'docs/readme.md': 'changed\n' }, { push: true });
    const l = p.team('land', 'T-001', '--wc', 'wca', '--by', 'dev2'); assert.equal(l.status, 0, l.out);
    assert.equal(p.row('T-001').status, 'merged');
  } finally { p.done(); }
});

test('C2 removing a co-author: only the coordinator, only with a --why; the why is logged; the removed name may then review', () => {
  const p = project([{ id: 'T-001', status: 'in-review', owner: 'dev3', reviewer: 'dev1', coauthors: ['dev1', 'dev4'] }]);
  try {
    for (const [a, why] of [[['--by', 'dev3', '--why', 'x'], 'the owner'], [['--why', 'x'], 'no --by'], [['--by', 'coordinator'], 'no --why'], [['--by', 'coordinator', '--why', '  '], 'blank --why']]) {
      refusedNoTrace(p, 'T-001', () => p.team('task', 'set', 'T-001', 'coauthors=dev4', ...a), why);
    }
    const r = p.team('task', 'set', 'T-001', 'coauthors=dev4', '--by', 'coordinator', '--why', 'dev1 was assigned but never built'); assert.equal(r.status, 0, r.out);
    assert.deepEqual(lower(list(p.row('T-001').coauthors)), ['dev4']);
    assert.match(p.logsText(), /dev1 was assigned but never built/, 'the removal is logged');
    const ok = review(p, 'T-001', 'dev1', 'Result: approved\nfine'); assert.equal(ok.status, 0, ok.out);
    assert.equal(p.row('T-001').status, 'approved');
  } finally { p.done(); }
});

test('C1 a co-author list survives other task set fields (additive field)', () => {
  const p = project([{ id: 'T-001', status: 'in-progress', owner: 'dev3', reviewer: 'dev2', coauthors: ['dev1'] }]);
  try {
    assert.equal(p.team('task', 'set', 'T-001', 'status=paused', 'criteria=x', '--by', 'coordinator').status, 0);
    assert.deepEqual(lower(list(p.row('T-001').coauthors)), ['dev1']);
  } finally { p.done(); }
});

// ================================================================ item 3: the changes-requested refusal names the next step (R8)

const NEXT = (r) => {
  assert.match(r.out, /T-001 is changes-requested/, r.out);
  assert.match(r.out, /the author \(dev1\) hands off again/, r.out);
  assert.match(r.out, /team handoff T-001 --wc \S+ --by dev1/, r.out);
  assert.match(r.out, /never both/, r.out);
};

test('R3 land of a changes-requested row: exit 1 as today, the text names the author and the hand-off command; nothing moves', () => {
  const p = project([{ id: 'T-001', status: 'changes-requested', owner: 'dev1', reviewer: 'dev2' }], { copies: ['wca'] });
  try {
    p.work('wca', 'T-001-x', { 'docs/readme.md': 'changed\n' }, { push: true });
    const main = p.mainSha();
    const r = p.team('land', 'T-001', '--wc', 'wca', '--by', 'dev2');
    assert.equal(r.status, 1, `same exit code as today: ${r.out}`); NEXT(r);
    assert.equal(p.mainSha(), main); assert.equal(p.row('T-001').status, 'changes-requested');
  } finally { p.done(); }
});

test('R3 land of an in-review row keeps the plain refusal (no hand-off text)', () => {
  const p = project([{ id: 'T-001', status: 'in-review', owner: 'dev1', reviewer: 'dev2' }], { copies: ['wca'] });
  try {
    const r = p.team('land', 'T-001', '--wc', 'wca', '--by', 'dev2');
    assert.equal(r.status, 1, r.out); assert.match(r.out, /only approved tasks land/); assert.doesNotMatch(r.out, /hands off again/);
  } finally { p.done(); }
});

test('R3 approve note on a changes-requested row: exit 0 and status unchanged as today; the output names the next step', () => {
  const p = project([{ id: 'T-001', status: 'changes-requested', owner: 'dev1', reviewer: 'dev2' }]);
  try {
    const r = review(p, 'T-001', 'dev2', 'Result: approved\nfixed it myself');
    assert.equal(r.status, 0, `same exit code as today: ${r.out}`); NEXT(r);
    assert.equal(p.row('T-001').status, 'changes-requested');
  } finally { p.done(); }
});

// Builder addition (dev2, T-414): the other input path to the approval of an OD-031 row, `task set status=approved`,
// needs the newest REVIEW block to be an approval with a Mutation: line, as the note path does.
test('E2 task set status=approved on a waived:OD-031 row: refused without an approving REVIEW block with a Mutation: line', async () => {
  const fs = await import('node:fs'); const path = await import('node:path');
  const p = project([E2E_REVIEW]);
  try {
    refusedNoTrace(p, 'T-001', () => p.team('task', 'set', 'T-001', 'status=approved', '--by', 'dev2'), 'no REVIEW block');
    const f = path.join(p.tmp, 'tracking', 'notes', 'T-001.md');
    fs.writeFileSync(f, '# T-001 notes\n\n### 2026-12-09 06:00 · dev2 · REVIEW\nResult: approved\nran: the suite\n');
    refusedNoTrace(p, 'T-001', () => p.team('task', 'set', 'T-001', 'status=approved', '--by', 'dev2'), 'REVIEW without Mutation:');
    fs.appendFileSync(f, '\n### 2026-12-09 06:10 · dev2 · REVIEW\nResult: approved\nMutation: dropped the merge step; the E2E went red\n');
    const ok = p.team('task', 'set', 'T-001', 'status=approved', '--by', 'dev2'); assert.equal(ok.status, 0, ok.out);
    assert.equal(p.row('T-001').status, 'approved');
  } finally { p.done(); }
});

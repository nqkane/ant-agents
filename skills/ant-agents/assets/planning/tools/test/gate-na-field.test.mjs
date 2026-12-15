// T-422 (D-098 A1): the gate self-test "not applicable" is a coordinator's row field read by handoff/land, guarded by a
// comment-only check of scripts/check.sh; the --gate-self-test-na flag is gone. Written before the build by the test
// writer (D-017 A4, D-085), from D-098 A1 and the CLI surface only. Real temp git repos, the real store, real
// `agent start` + `pool claim` (the copies are claimed by the author and by the reviewer, as in real use: A1 found the
// old tests passed on an unclaimed copy only). Rulings assumed here (builder: CHECKPOINT if contested):
//   N1 The field and its verb: `task set T-NNN gateSelfTestNa="<reason>" --by coordinator` sets it;
//      `gateSelfTestNa=` (empty) clears it. Anyone else (author, reviewer, another developer, no --by) is refused,
//      exit != 0, row unchanged. A blank reason never counts as set (refused at set, or stored and ignored: either way
//      the hand-off is still refused).
//   N2 With the field set, item 3 passes only when every added and removed line of scripts/check.sh in the branch
//      diff (merge-base..HEAD at hand-off, main...head at land) is blank or starts with `#` after leading spaces;
//      line 1 (the shebang) is never a comment: any change to it is refused. A trailing `# ...` after code is code.
//      The refusal names "self-test" (as today) and "comment"; a refused hand-off leaves no trace (T-393 G1).
//   N3 The reason is written in the HANDOFF block and in the LANDED block of the task note.
//   N4 `--gate-self-test-na` on handoff/land is refused for everyone (the coordinator too, any diff), naming the row
//      field and `task set`; nothing pushed, main unchanged.
//   N5 The field is per row: set on another row it does not count.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { project as base, gitIn } from './helpers/project.mjs';

const FIELD = 'gateSelfTestNa';
const BRANCH = 'T-001-x';
const SHEBANG = '#!/bin/sh\n';
// the seed's scripts/check.sh is "#!/bin/sh\nexit 0\n" (helpers/project.mjs SEED)
const COMMENT_ONLY = { 'scripts/check.sh': `${SHEBANG}# gate: what the checks below do\n\n   # an indented comment\nexit 0\n` };
const SELF = { 'scripts/test-check.sh': `${SHEBANG}# self-test: one fixture passes, one fails\nexit 0\n` };
const OTHER = { 'docs/readme.md': 'changed\n' };
const CODE = [
  { name: 'one code line changed', files: { 'scripts/check.sh': `${SHEBANG}# a comment\nexit 1\n` } },
  { name: 'a code line removed, a comment added', files: { 'scripts/check.sh': `${SHEBANG}# exit 0 went away\n` } },
  { name: 'a code line added among comments', files: { 'scripts/check.sh': `${SHEBANG}# comment\ngrep -q x y && exit 1\n# comment\nexit 0\n` } },
  { name: 'a trailing comment after code', files: { 'scripts/check.sh': `${SHEBANG}exit 0 # still code\n` } },
  { name: 'the shebang (line 1) changed', files: { 'scripts/check.sh': '#!/bin/bash\nexit 0\n' } },
];

const row = (id, extra = {}) => ({ id, title: id, tier: 2, path: 'light', area: 'platform', owner: 'dev1', reviewer: 'dev2', status: 'in-progress', ...extra });

function project(rows = [row('T-001'), row('T-002', { owner: 'dev3', reviewer: 'dev4' })]) {
  const p = base(rows, { copies: ['wcx', 'wcy'] });
  const ok = (r, what) => { assert.equal(r.status, 0, `${what}\n${r.out}`); return r; };
  /** agent start + pool claim, as a developer run does; returns the claimed copy's name. */
  const claimAs = (holder, task = 'T-001') => {
    ok(p.team('agent', 'start', holder, '--role', 'developer', '--task', task), `agent start ${holder}`);
    const r = ok(p.team('pool', 'claim', '--holder', holder, '--task', task), `pool claim ${holder}`);
    const wc = path.basename(/wc=(.+)/.exec(r.stdout)[1].trim());
    assert.equal(p.state().claims?.[wc]?.holder, holder, `${wc} claimed by ${holder}`);
    return wc;
  };
  const setNa = (value, by = 'coordinator', id = 'T-001') => p.team('task', 'set', id, `${FIELD}=${value}`, ...(by ? ['--by', by] : []));
  const fieldOf = (id = 'T-001') => String(p.row(id)?.[FIELD] ?? '').trim();
  /** the author's branch: one commit per file set, on top of origin/main, in the author's claimed copy */
  const branch = (wc, ...commits) => {
    p.work(wc, BRANCH, commits[0]);
    for (const files of commits.slice(1)) {
      const d = p.wcs[wc];
      for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), c); }
      gitIn(d, 'add', ...Object.keys(files)); gitIn(d, 'commit', '-q', '-m', '[dev1] T-001: more');
    }
  };
  const handoff = (wc, ...extra) => p.team('handoff', 'T-001', '--wc', wc, '--by', 'dev1', ...extra);
  const status = (id = 'T-001') => p.row(id)?.status;
  const runs = (id = 'T-001') => p.readLog('runs').filter((r) => r.task === id);
  const noTrace = (before = 'in-progress') => {
    assert.equal(status(), before, 'T-001 keeps its status');
    assert.equal(p.remoteHas(BRANCH), false, 'no push of the branch');
    assert.doesNotMatch(p.note('T-001'), /HANDOFF/, 'no HANDOFF block');
    assert.deepEqual(runs(), [], 'no check run');
  };
  /** the reviewer's side: approves, claims its own copy, checks out the pushed branch there */
  const reviewerCopy = () => {
    ok(p.team('note', 'T-001', '--by', 'dev2', '--kind', 'review', 'Result: approved\nRan: the gate self-test.\nMutation: comment guard made to pass always; red.'), 'review note');
    assert.equal(status(), 'approved', 'the approving review moves the row');
    const wc = claimAs('dev2');
    const d = p.wcs[wc]; gitIn(d, 'fetch', '-q', 'origin');
    assert.equal(gitIn(d, 'checkout', '-q', '-B', BRANCH, `origin/${BRANCH}`).status, 0, 'reviewer checks out the branch');
    return wc;
  };
  const land = (wc, ...extra) => p.team('land', 'T-001', '--wc', wc, '--by', 'dev2', ...extra);
  /** the body of the newest note block of `kind` (HANDOFF, LANDED, ...) */
  const block = (kind) => {
    const parts = p.note('T-001').split(/\n### /).filter((b) => new RegExp(`· ${kind}\\n`).test(b));
    return parts.length ? parts[parts.length - 1] : '';
  };
  return { ...p, ok, claimAs, setNa, fieldOf, branch, handoff, status, noTrace, reviewerCopy, land, block };
}

// ================================================================ the way out, end to end, from claimed copies

test('field set by the coordinator: the author hands off a comment-only check.sh change from its claimed copy, the reviewer lands it from its own; the reason in both notes', () => {
  const p = project();
  try {
    const reason = 'comment reworded, no rule changed';
    p.ok(p.setNa(reason), 'coordinator sets the field');
    assert.equal(p.fieldOf(), reason, 'the row holds the reason');
    const wc = p.claimAs('dev1'); p.branch(wc, COMMENT_ONLY);
    const h = p.handoff(wc); assert.equal(h.status, 0, h.out);
    assert.equal(p.status(), 'in-review');
    assert.ok(p.block('HANDOFF').includes(reason), `reason in the HANDOFF block:\n${p.note('T-001')}`);
    const before = p.mainSha();
    const l = p.land(p.reviewerCopy()); assert.equal(l.status, 0, l.out);
    assert.notEqual(p.mainSha(), before, 'landed');
    assert.equal(p.status(), 'merged');
    assert.ok(p.block('LANDED').includes(reason), `reason in the LANDED block:\n${p.note('T-001')}`);
  } finally { p.done(); }
});

test('field absent: a comment-only check.sh change from the author\'s claimed copy is refused (today\'s refusal), no trace', () => {
  const p = project();
  try {
    const wc = p.claimAs('dev1'); p.branch(wc, COMMENT_ONLY);
    const r = p.handoff(wc); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /self-test/i, r.out);
    p.noTrace();
  } finally { p.done(); }
});

test('field absent at land: a comment-only check.sh change is refused at land too, main unchanged', () => {
  const p = project([row('T-001', { status: 'in-review' }), row('T-002', { owner: 'dev3', reviewer: 'dev4' })]);
  try {
    const a = p.claimAs('dev1'); p.work(a, BRANCH, COMMENT_ONLY, { push: true });
    const before = p.mainSha();
    const r = p.land(p.reviewerCopy()); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /self-test/i, r.out);
    assert.equal(p.mainSha(), before, 'main unchanged');
  } finally { p.done(); }
});

// ================================================================ N1: only the coordinator sets or clears the field

for (const by of ['dev1', 'dev2', 'dev3', '']) {
  const who = by ? `${by}${by === 'dev1' ? ' (the author)' : by === 'dev2' ? ' (the reviewer)' : ''}` : 'no --by';
  test(`task set ${FIELD}= by ${who} → refused, row unchanged; the hand-off is still refused`, () => {
    const p = project();
    try {
      const r = p.setNa('comment only', by); assert.notEqual(r.status, 0, `refused\n${r.out}`);
      assert.match(r.out, /coordinator/i, 'the refusal names who may set it');
      assert.equal(p.fieldOf(), '', 'nothing written');
      const wc = p.claimAs('dev1'); p.branch(wc, COMMENT_ONLY);
      const h = p.handoff(wc); assert.notEqual(h.status, 0, h.out); assert.match(h.out, /self-test/i);
      p.noTrace();
    } finally { p.done(); }
  });
}

test(`clearing: the author cannot clear the coordinator's field; the coordinator clears it (${FIELD}=) and the refusal is back`, () => {
  const p = project();
  try {
    p.ok(p.setNa('typo in a comment'), 'set');
    const dev = p.setNa('', 'dev1'); assert.notEqual(dev.status, 0, `author clearing refused\n${dev.out}`);
    assert.equal(p.fieldOf(), 'typo in a comment', 'still set');
    p.ok(p.setNa(''), 'coordinator clears');
    assert.equal(p.fieldOf(), '', 'cleared');
    const wc = p.claimAs('dev1'); p.branch(wc, COMMENT_ONLY);
    const h = p.handoff(wc); assert.notEqual(h.status, 0, h.out); assert.match(h.out, /self-test/i);
    p.noTrace();
  } finally { p.done(); }
});

test('a blank reason never counts: set "   " by the coordinator, the comment-only hand-off is still refused', () => {
  const p = project();
  try {
    p.setNa('   '); // refused or stored blank: either way not a reason
    const wc = p.claimAs('dev1'); p.branch(wc, COMMENT_ONLY);
    const h = p.handoff(wc); assert.notEqual(h.status, 0, h.out); assert.match(h.out, /self-test/i);
    p.noTrace();
  } finally { p.done(); }
});

test('N5: the field on another row (T-002) does not let T-001 through', () => {
  const p = project();
  try {
    p.ok(p.setNa('comment only', 'coordinator', 'T-002'), 'set on T-002');
    const wc = p.claimAs('dev1'); p.branch(wc, COMMENT_ONLY);
    const h = p.handoff(wc); assert.notEqual(h.status, 0, h.out); assert.match(h.out, /self-test/i);
    p.noTrace();
  } finally { p.done(); }
});

// ================================================================ N2: with the field set, only comment lines pass

for (const c of CODE) {
  test(`field set + ${c.name} → hand-off refused (not comment-only), no trace`, () => {
    const p = project();
    try {
      p.ok(p.setNa('comment only, says the reason'), 'set');
      const wc = p.claimAs('dev1'); p.branch(wc, c.files);
      const h = p.handoff(wc); assert.notEqual(h.status, 0, h.out);
      assert.match(h.out, /self-test/i, h.out); assert.match(h.out, /comment/i, h.out);
      p.noTrace();
    } finally { p.done(); }
  });
}

test('field set + a code change in an earlier commit, comments in the last: the branch diff is judged → refused', () => {
  const p = project();
  try {
    p.ok(p.setNa('comment only'), 'set');
    const wc = p.claimAs('dev1');
    p.branch(wc, { 'scripts/check.sh': `${SHEBANG}grep -q x y && exit 1\nexit 0\n` }, { 'scripts/check.sh': `${SHEBANG}# a comment\ngrep -q x y && exit 1\nexit 0\n` });
    const h = p.handoff(wc); assert.notEqual(h.status, 0, h.out); assert.match(h.out, /self-test/i, h.out);
    p.noTrace();
  } finally { p.done(); }
});

test('field set + a code change with its self-test (test-check.sh changed) → passes (the guard applies only without the self-test)', () => {
  const p = project();
  try {
    p.ok(p.setNa('set earlier, not needed now'), 'set');
    const wc = p.claimAs('dev1'); p.branch(wc, { ...CODE[0].files, ...SELF });
    const h = p.handoff(wc); assert.equal(h.status, 0, h.out); assert.equal(p.status(), 'in-review');
  } finally { p.done(); }
});

test('field set + a branch that does not touch check.sh → passes', () => {
  const p = project();
  try {
    p.ok(p.setNa('comment only'), 'set');
    const wc = p.claimAs('dev1'); p.branch(wc, OTHER);
    const h = p.handoff(wc); assert.equal(h.status, 0, h.out); assert.equal(p.status(), 'in-review');
  } finally { p.done(); }
});

test('field set + a code line in check.sh at land (reviewer\'s claimed copy) → refused, main unchanged', () => {
  const p = project([row('T-001', { status: 'in-review' }), row('T-002', { owner: 'dev3', reviewer: 'dev4' })]);
  try {
    p.ok(p.setNa('comment only'), 'set');
    const a = p.claimAs('dev1'); p.work(a, BRANCH, CODE[0].files, { push: true });
    const before = p.mainSha();
    const r = p.land(p.reviewerCopy()); assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, /self-test/i, r.out); assert.match(r.out, /comment/i, r.out);
    assert.equal(p.mainSha(), before, 'main unchanged');
  } finally { p.done(); }
});

// ================================================================ N4: the old flag is gone

test('hand-off --gate-self-test-na by the holder → refused naming the row field, no trace (even with nothing gated in the diff)', () => {
  const p = project();
  try {
    const wc = p.claimAs('dev1'); p.branch(wc, OTHER);
    const h = p.handoff(wc, '--gate-self-test-na', 'comment only');
    assert.notEqual(h.status, 0, h.out);
    assert.ok(h.out.includes(FIELD), `names the row field ${FIELD}:\n${h.out}`); assert.match(h.out, /task set/, h.out);
    p.noTrace();
  } finally { p.done(); }
});

test('hand-off --gate-self-test-na ... --by coordinator (an unclaimed copy, the old way) → refused naming the row field', () => {
  const p = project();
  try {
    p.ok(p.setNa('comment only'), 'set'); // even with the field set: the flag itself is refused
    p.work('wcx', BRANCH, COMMENT_ONLY);
    const h = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'coordinator', '--gate-self-test-na', 'comment reworded');
    assert.notEqual(h.status, 0, h.out);
    assert.ok(h.out.includes(FIELD), `names the row field ${FIELD}:\n${h.out}`); assert.match(h.out, /task set/, h.out);
    p.noTrace();
  } finally { p.done(); }
});

test('land --gate-self-test-na by the reviewer from its claimed copy → refused naming the row field, main unchanged', () => {
  const p = project([row('T-001', { status: 'in-review' }), row('T-002', { owner: 'dev3', reviewer: 'dev4' })]);
  try {
    const a = p.claimAs('dev1'); p.work(a, BRANCH, OTHER, { push: true });
    const before = p.mainSha();
    const r = p.land(p.reviewerCopy(), '--gate-self-test-na', 'typo in a comment');
    assert.notEqual(r.status, 0, r.out);
    assert.ok(r.out.includes(FIELD), `names the row field ${FIELD}:\n${r.out}`); assert.match(r.out, /task set/, r.out);
    assert.equal(p.mainSha(), before, 'main unchanged');
    assert.equal(p.status(), 'approved', 'still approved: the flag is a usage error, not a send-back');
  } finally { p.done(); }
});

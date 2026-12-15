// T-414 (D-101 items 4-5; retro 2026-12-09 R9, OD-032): written before the build by the test writer (D-017 A4, D-085),
// from D-101's items, failure modes and test strategy and the CLI surface only (`merge-main`, the Bash hook, `task add`,
// `handoff`, `land`). Hermetic (D-089): helpers/project.mjs; real temp git repos and the real store, no fake git.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   M1 The hook is run as Claude Code runs it: `node tools/hooks/guard-bash.mjs` with JSON {cwd, tool_input:{command}}
//      on stdin; block = exit 2 with a message naming `team merge-main`; allowed = exit 0. The pool root is config
//      pool.dir resolved on the planning root (here <tmp>/pool).
//   M2 A config without pool.dir (the pool root cannot be read) blocks a `git merge`/`git pull` with a reason; a
//      read-only git command (`git status`) still passes.
//   M3 `team merge-main T --wc <copy> --by A` succeeds (exit 0) with one merge commit whose parents are the old HEAD and
//      origin/main, title starting `[A] T:` (the hook's commit form), clean tree. Up to date = exit 0, HEAD unchanged.
//      A refusal exits ≠ 0 (conflict: 6) and changes nothing: HEAD, the tree and the store's claims as they were, no
//      MERGE_HEAD. A conflict leaves the merge in the tree for the author (MERGE_HEAD present) and lists the files.
//      merge-main does not push and takes no landing lock (it runs while another agent holds `landing`).
//   T1 `task add --files`: the tier classifies the named files only (OD-032); without --files the area's paths as today.
//      Hand-off of a row whose branch diff classifies above the row's tier is refused naming the file, leaving no
//      trace (no push, no HANDOFF block, tier and status unchanged). A diff at or below the row's tier passes.
// Not tested: a git timeout inside merge-main; a symlinked pool root spelled through its link (the hook resolves both
// forms per lib/scratch.mjs, unproven here); `git pull --rebase` (blocked as a pull, not judged separately).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { project, gitIn } from './helpers/project.mjs';

// ================================================================ item 4a: the hook blocks raw merge/pull in the pool

const blocked = (r, what) => { assert.equal(r.status, 2, `${what}: blocked (exit 2)\n${r.out}`); assert.match(r.stderr, /team merge-main/, `${what}: names team merge-main\n${r.out}`); };
const allowed = (r, what) => assert.equal(r.status, 0, `${what}: allowed\n${r.out}`);

test('M1 hook: raw git merge / git pull whose directory is under the pool root → blocked (hostile forms)', () => {
  const p = project([], { copies: ['wc-2'] });
  try {
    const pool = path.join(p.tmp, 'pool'); const wc = path.join(pool, 'wc-2'); fs.mkdirSync(path.join(wc, 'sub dir'), { recursive: true });
    const cases = [
      [`cd ${wc} && git merge origin/main`, p.tmp, 'cd absolute && merge'],
      ['cd pool/wc-2 && git merge origin/main', p.tmp, 'cd relative to the planning cwd'],
      [`cd ${wc}; git merge --no-ff origin/main`, p.tmp, '; chain'],
      [`cd ${wc} && git status && git merge origin/main`, p.tmp, 'merge later in an && chain'],
      [`git -C ${wc} merge origin/main`, p.tmp, 'git -C'],
      [`git -C "${wc}" merge origin/main`, p.tmp, 'git -C quoted'],
      [`cd "${path.join(wc, 'sub dir')}" && git merge origin/main`, p.tmp, 'quoted path with a space'],
      ['git merge origin/main', wc, 'hook cwd is the copy'],
      ['git merge origin/main', path.join(wc, 'sub dir'), 'hook cwd below the copy'],
      ['git -c core.editor=true merge origin/main', wc, 'git -c option before merge'],
      ['git pull', wc, 'git pull in the copy'],
      [`git -C ${wc} pull origin main`, p.tmp, 'git -C pull'],
      [`cd ${wc} && git pull --ff-only`, p.tmp, 'cd && pull'],
      [`WC=${wc}; git -C "$WC" merge origin/main`, p.tmp, 'env var path, the pool root named'],
      [`cd ${pool}/$X && git merge origin/main`, p.tmp, 'unresolvable path under the named pool root'],
      ['true && git merge origin/main', wc, 'chain in the copy'],
    ];
    for (const [cmd, cwd, what] of cases) blocked(p.hook(cmd, cwd), what);
  } finally { p.done(); }
});

test('M1 hook: allowed forms (merge --abort/--continue/--quit, merge in planning, fetch/rebase/commit/merge-base/log in the copy, team merge-main)', () => {
  const p = project([], { copies: ['wc-2'] });
  try {
    const wc = path.join(p.tmp, 'pool', 'wc-2');
    const cases = [
      ['git merge --abort', wc], ['git merge --continue', wc], ['git merge --quit', wc], [`git -C ${wc} merge --abort`, p.tmp],
      ['git merge origin/main', p.tmp], ['git pull', p.tmp],
      ['git fetch origin', wc], ['git rebase origin/main', wc], ['git commit -m "[dev1] T-001: fix"', wc],
      ['git merge-base HEAD origin/main', wc], ['git log --merges --oneline', wc], ['git status', wc],
      [`node tools/team.mjs merge-main T-001 --wc wc-2 --by dev1`, p.tmp],
    ];
    for (const [cmd, cwd] of cases) allowed(p.hook(cmd, cwd), `${cmd} @ ${path.relative(p.tmp, cwd) || 'planning'}`);
  } finally { p.done(); }
});

// T-479 (minor-findings tooling line, T-414 review): the other ways to point git at a pool copy or to spell a merge.
test('T-479 hook: --git-dir/--work-tree, GIT_DIR/GIT_WORK_TREE, eval, xargs and alias forms of merge/pull in a pool copy → blocked', () => {
  const p = project([], { copies: ['wc-2'] });
  try {
    const wc = path.join(p.tmp, 'pool', 'wc-2'); const gd = path.join(wc, '.git');
    gitIn(wc, 'config', 'alias.up', 'pull'); gitIn(wc, 'config', 'alias.syn', '!git merge origin/main'); gitIn(wc, 'config', 'alias.mm', '-c core.editor=true merge');
    const cases = [
      [`git --git-dir=${gd} merge origin/main`, p.tmp, '--git-dir='],
      [`git --git-dir ${gd} --work-tree ${wc} merge origin/main`, p.tmp, '--git-dir / --work-tree words'],
      [`git --work-tree=${wc} pull`, p.tmp, '--work-tree='],
      ['git --git-dir=pool/wc-2/.git merge origin/main', p.tmp, '--git-dir relative'],
      [`GIT_DIR=${gd} git merge origin/main`, p.tmp, 'GIT_DIR on the command'],
      [`GIT_WORK_TREE=${wc} GIT_DIR=${gd} git pull`, p.tmp, 'GIT_WORK_TREE + GIT_DIR'],
      [`env GIT_DIR=${gd} git merge origin/main`, p.tmp, 'env GIT_DIR='],
      [`export GIT_DIR=${gd}; git merge origin/main`, p.tmp, 'exported earlier'],
      [`GIT_DIR=${gd}; git merge origin/main`, p.tmp, 'assigned earlier'],
      [`eval "git -C ${wc} merge origin/main"`, p.tmp, 'eval quoted'],
      ['eval git merge origin/main', wc, 'eval words'],
      [`bash -c "eval git -C ${wc} pull"`, p.tmp, 'eval inside sh -c'],
      [`echo origin/main | xargs git -C ${wc} merge`, p.tmp, 'xargs git -C'],
      ['echo origin/main | xargs -n 1 -P 2 git merge', wc, 'xargs with valued options'],
      ['git -c alias.m=merge m origin/main', wc, '-c alias'],
      ["git -c 'alias.s=!git merge origin/main' s", wc, '-c ! alias'],
      ['git config alias.m merge && git m origin/main', wc, 'alias set earlier in the command'],
      ['git up', wc, 'alias from the copy config (pull)'],
      [`git -C ${wc} up`, p.tmp, 'alias from the copy config via -C'],
      ['git syn', wc, '! alias from the copy config'],
      ['git mm origin/main', wc, 'alias with options before merge'],
    ];
    for (const [cmd, cwd, what] of cases) blocked(p.hook(cmd, cwd), what);
    const ok = [
      [`git --git-dir=${path.join(p.tmp, 'seed', '.git')} merge origin/main`, p.tmp, 'git-dir outside the pool'],
      [`export GIT_DIR=${gd}; unset GIT_DIR; git merge origin/main`, p.tmp, 'unset again'],
      ['git -c alias.m=log m', wc, 'alias to log'],
      ['echo x | xargs git log', wc, 'xargs log'],
      ['eval git merge --abort', wc, 'eval merge --abort'],
      [`GIT_DIR=${gd} git status`, p.tmp, 'GIT_DIR read-only command'],
      ['git st', wc, 'unknown alias'],
    ];
    gitIn(wc, 'config', 'alias.lg', 'log --oneline');
    ok.push(['git lg', wc, 'alias from the copy config to log']);
    for (const [cmd, cwd, what] of ok) allowed(p.hook(cmd, cwd), what);
  } finally { p.done(); }
});

test('M2 hook: the pool root cannot be read from config → merge blocked with a reason; reading stays free', () => {
  const p = project([], { copies: ['wc-2'] });
  try {
    const f = path.join(p.tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(f, 'utf8')); delete cfg.pool.dir; fs.writeFileSync(f, JSON.stringify(cfg));
    const wc = path.join(p.tmp, 'pool', 'wc-2');
    const r = p.hook('git merge origin/main', wc); assert.equal(r.status, 2, r.out); assert.match(r.stderr, /pool/i, r.out);
    allowed(p.hook('git status', wc), 'git status');
  } finally { p.done(); }
});

// ================================================================ item 4b: team merge-main

const mm = (p, id, wc, by) => p.team('merge-main', id, '--wc', wc, '--by', by);
const head = (p, wc) => gitIn(p.wcs[wc], 'rev-parse', 'HEAD').stdout.trim();
const clean = (p, wc) => gitIn(p.wcs[wc], 'status', '--porcelain').stdout.trim() === '';
const merging = (p, wc) => fs.existsSync(path.join(p.wcs[wc], '.git', 'MERGE_HEAD'));
function setup({ conflict = false } = {}) {
  const p = project([{ id: 'T-001' }, { id: 'T-002' }], { copies: ['wca', 'wcb'] });
  p.work('wca', 'T-001-merge', conflict ? { 'shared.txt': 'mine\n' } : { 'docs/mine.md': 'mine\n' });
  p.advanceMain(conflict ? { 'shared.txt': 'theirs\n' } : { 'docs/theirs.md': 'theirs\n' });
  p.claim('wca', 'dev1', 'T-001');
  return p;
}
function unchanged(p, wc, before, what) {
  assert.equal(head(p, wc), before, `${what}: HEAD unchanged`);
  assert.ok(clean(p, wc), `${what}: tree clean`); assert.ok(!merging(p, wc), `${what}: no merge in progress`);
}

test('M3 merge-main: the holder, its task, its branch → one merge commit of origin/main, standard title, clean tree, not pushed', () => {
  const p = setup();
  try {
    const before = head(p, 'wca'); const main = p.mainSha();
    const r = mm(p, 'T-001', 'wca', 'dev1'); assert.equal(r.status, 0, r.out);
    const parents = gitIn(p.wcs.wca, 'rev-list', '--parents', '-n', '1', 'HEAD').stdout.trim().split(' ').slice(1);
    assert.deepEqual(parents, [before, main], 'a --no-ff merge of the old HEAD and the latest main');
    assert.match(gitIn(p.wcs.wca, 'log', '-1', '--format=%s').stdout, /^\[dev1\] T-001: /, 'the standard commit title');
    assert.ok(clean(p, 'wca')); assert.ok(fs.existsSync(path.join(p.wcs.wca, 'docs', 'theirs.md')));
    assert.equal(p.remoteHas('T-001-merge'), false, 'merge-main does not push');
    const again = mm(p, 'T-001', 'wca', 'dev1'); assert.equal(again.status, 0, `up to date: exit 0\n${again.out}`);
    assert.deepEqual(gitIn(p.wcs.wca, 'rev-list', '--parents', '-n', '1', 'HEAD').stdout.trim().split(' ').slice(1), [before, main], 'up to date: no new commit');
  } finally { p.done(); }
});

test('M3 merge-main: refused for another holder, another task, the wrong branch, an unclaimed copy, missing flags; nothing merged', () => {
  const p = setup();
  try {
    const before = head(p, 'wca'); const claims = JSON.stringify(p.state().claims);
    for (const [args, what] of [
      [['T-001', '--wc', 'wca', '--by', 'dev2'], 'not the holder'],
      [['T-002', '--wc', 'wca', '--by', 'dev1'], "not the claim's task"],
      [['T-001', '--wc', 'wca'], 'no --by'],
      [['T-001', '--by', 'dev1'], 'no --wc'],
    ]) { const r = p.team('merge-main', ...args); assert.notEqual(r.status, 0, `${what}\n${r.out}`); unchanged(p, 'wca', before, what); }
    assert.equal(JSON.stringify(p.state().claims), claims, 'claims unchanged');
    // the branch must start T-001-: a branch of another task in the right claim is refused
    gitIn(p.wcs.wca, 'checkout', '-q', '-b', 'T-0012-other'); const b2 = head(p, 'wca');
    const wrong = mm(p, 'T-001', 'wca', 'dev1'); assert.notEqual(wrong.status, 0, wrong.out); unchanged(p, 'wca', b2, 'branch T-0012-other');
    gitIn(p.wcs.wca, 'checkout', '-q', '--detach'); const det = mm(p, 'T-001', 'wca', 'dev1'); assert.notEqual(det.status, 0, det.out); unchanged(p, 'wca', b2, 'detached HEAD');
    // an unclaimed copy on a matching branch
    p.work('wcb', 'T-002-x', { 'docs/b.md': 'b\n' }); const bb = head(p, 'wcb');
    const un = mm(p, 'T-002', 'wcb', 'dev1'); assert.notEqual(un.status, 0, un.out); unchanged(p, 'wcb', bb, 'unclaimed copy');
  } finally { p.done(); }
});

test('M3 merge-main: a conflict → exit 6, the file listed, the merge left in the tree for the author', () => {
  const p = setup({ conflict: true });
  try {
    const r = mm(p, 'T-001', 'wca', 'dev1');
    assert.equal(r.status, 6, r.out); assert.match(r.out, /shared\.txt/, r.out);
    assert.ok(merging(p, 'wca'), 'MERGE_HEAD present: the author resolves and commits by path');
  } finally { p.done(); }
});

test('M3 merge-main: fetch fails → refused before the merge, nothing merged', () => {
  const p = setup();
  try {
    const before = head(p, 'wca');
    fs.renameSync(path.join(p.tmp, 'remote.git'), path.join(p.tmp, 'remote.gone'));
    const r = mm(p, 'T-001', 'wca', 'dev1'); assert.notEqual(r.status, 0, r.out); unchanged(p, 'wca', before, 'fetch failed');
  } finally { p.done(); }
});

test('M3 merge-main: takes no landing lock (works while another agent holds landing) and leaves none', () => {
  const p = setup();
  try {
    const l = p.team('lock', 'acquire', 'landing', '--holder', 'dev5', '--ttl', '30'); assert.equal(l.status, 0, l.out);
    const before = head(p, 'wca');
    const r = mm(p, 'T-001', 'wca', 'dev1'); assert.equal(r.status, 0, r.out);
    assert.notEqual(head(p, 'wca'), before, 'merged while landing is held');
    assert.equal(gitIn(p.wcs.wca, 'merge-base', '--is-ancestor', p.mainSha(), 'HEAD').status, 0, 'main is in the branch');
    assert.equal(p.state().locks.landing?.holder, 'dev5', 'the landing lock is untouched');
  } finally { p.done(); }
});

// ================================================================ item 5: tier from --files (OD-032)

const add = (p, ...a) => p.team('task', 'add', '--title', 'row', '--story', 'S', ...a);
for (const [what, args, tier] of [
  ['platform area, --files docs/x.md → 0 (OD-032)', ['--area', 'platform', '--files', 'docs/x.md'], 0],
  ['platform area, --files docs/x.md --tier 0 → kept 0', ['--area', 'platform', '--files', 'docs/x.md', '--tier', '0'], 0],
  ['kernel area, --files docs/a.md → 0 (the named files only)', ['--area', 'kernel', '--files', 'docs/a.md'], 0],
  ['platform area, --files docs/x.md,scripts/check.sh → 2', ['--area', 'platform', '--files', 'docs/x.md,scripts/check.sh'], 2],
  ['platform area, --files docs/x.md,weird/thing.bin → 2 (unknown path)', ['--area', 'platform', '--files', 'docs/x.md,weird/thing.bin'], 2],
  ['platform area, no --files → the area tier 2', ['--area', 'platform'], 2],
  ['kernel area, no --files → the area tier 2', ['--area', 'kernel'], 2],
]) {
  test(`T1 task add: ${what}`, () => {
    const p = project([]);
    try {
      const r = add(p, ...args); assert.equal(r.status, 0, r.out);
      assert.equal(p.rows().at(-1).tier, tier, `${what}: ${JSON.stringify(p.rows().at(-1))}`);
    } finally { p.done(); }
  });
}

test('T1 task add: --tier below the --files tier still refused; empty --files still refused; tier stays raise-only on set', () => {
  const p = project([{ id: 'T-001', tier: 2 }]);
  try {
    const before = p.tasksText();
    for (const a of [['--area', 'platform', '--files', 'docs/x.md,ci/a.yml', '--tier', '0'], ['--area', 'platform', '--files', ',']]) {
      const r = add(p, ...a); assert.notEqual(r.status, 0, r.out);
    }
    assert.equal(p.tasksText(), before);
    assert.notEqual(p.team('task', 'set', 'T-001', 'tier=0', '--by', 'coordinator').status, 0);
    assert.equal(p.row('T-001').tier, 2);
  } finally { p.done(); }
});

const noHandoffTrace = (p, id, tier, status) => {
  assert.equal(p.row(id).tier, tier, 'tier unchanged'); assert.equal(p.row(id).status, status, 'status unchanged');
  assert.equal(p.remoteHas(`${id}-x`), false, 'no push'); assert.doesNotMatch(p.note(id), /HANDOFF/, 'no HANDOFF block');
};

for (const [what, files, file] of [
  ['a ci file (tier 2)', { 'docs/a.md': 'a\n', 'ci/a.yml': 'x: 1\n' }, 'ci/a.yml'],
  ['an unknown path inside the area (tier 2)', { 'docs/a.md': 'a\n', 'thing.bin': 'x\n' }, 'thing.bin'],
]) {
  test(`T1 hand-off: a tier 0 row whose diff touches ${what} → refused naming ${file}, no trace`, () => {
    const p = project([{ id: 'T-001', tier: 0 }], { copies: ['wca'] });
    try {
      p.work('wca', 'T-001-x', files);
      const r = p.team('handoff', 'T-001', '--wc', 'wca', '--by', 'dev1');
      assert.notEqual(r.status, 0, r.out); assert.ok(r.out.includes(file), `names ${file}: ${r.out}`);
      noHandoffTrace(p, 'T-001', 0, 'in-progress');
    } finally { p.done(); }
  });
}

for (const [what, tier, files] of [['a tier 0 row, docs diff', 0, { 'docs/a.md': 'a\n' }], ['a tier 2 row, docs diff', 2, { 'docs/b.md': 'b\n' }]]) {
  test(`T1 hand-off: a diff at or below the row tier passes (${what}); the tier stays`, () => {
    const p = project([{ id: 'T-001', tier }], { copies: ['wca'] });
    try {
      p.work('wca', 'T-001-x', files);
      const r = p.team('handoff', 'T-001', '--wc', 'wca', '--by', 'dev1'); assert.equal(r.status, 0, r.out);
      assert.equal(p.row('T-001').status, 'in-review'); assert.equal(p.row('T-001').tier, tier);
    } finally { p.done(); }
  });
}

test('T1 land: a tier 0 row whose diff touches a tier 2 file → exit 7, main unchanged', () => {
  const p = project([{ id: 'T-001', tier: 0, status: 'approved' }], { copies: ['wca'] });
  try {
    p.work('wca', 'T-001-x', { 'docs/a.md': 'a\n', 'ci/a.yml': 'x: 1\n' }, { push: true });
    const main = p.mainSha();
    const r = p.team('land', 'T-001', '--wc', 'wca', '--by', 'dev2');
    assert.equal(r.status, 7, r.out); assert.equal(p.mainSha(), main);
  } finally { p.done(); }
});

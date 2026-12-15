// T-281 (tooling minor batch, QA batch 4 + T-275 review minors). Written before the build by a test writer who is
// not the builder (D-074 patch flow), from the task criteria, the T-275 REVIEW findings and the CLI surface only.
// Real temp git repos and the real store, no fake git; each test runs a copied tool on a throwaway project.
//   1. `team metrics` counts patch-flow landings: a planning commit "[coordinator] T-NNN: apply approved patch ..."
//      is a landing of T-NNN, counted by the row's kind like a product "Land T-NNN:" commit (so T-271/T-272/T-275
//      show as improvement landings).
//   2. `team land`: "nobody lands their own task" ignores letter case (as sameAgent does since T-275).
//   3. `team note --by X`: X must be a configured agent name (dev1..dev<developers> + the role keys of config models,
//      the scratch allow-list's source); an unknown one-word name (dev9) is refused, nothing written, and a TESTS block
//      by an unknown name never counts as another agent's.
//   4. The case-blind self-review check (T-275) gets its test: a REVIEW by the owner in another letter case is refused.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   R1 only the coordinator's apply commits count (subject starts "[coordinator] T-NNN: apply approved patch"), on the
//      planning repo's first-parent history; reverts, other prefixes, other coordinator commits and a body line do not;
//      a task applied twice in one window (recut) is one landing. No planning git = product landings only, no error.
//   R2 land's own-task refusal comes first (before the copy/holder check), so its message is the one printed.
//   R3 known names are matched ignoring letter case (T-275: a case variant is the same agent), so a case variant of
//      the owner reaches the self-review / own-task checks; the header may keep or normalise the case (not judged).
//   R4 the name check is at `team note` and in the TESTS count; other --by flags are not judged here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const HOUR = 60 * 60_000;
const SEED = {
  'Cargo.toml': '[workspace]\nmembers = ["crates/acme-kernel"]\nresolver = "2"\n',
  'crates/acme-kernel/Cargo.toml': '[package]\nname = "acme-kernel"\nversion = "0.1.0"\nedition = "2021"\n',
  'crates/acme-kernel/src/lib.rs': 'base\n',
};

// A project: tools + config + a task list, product remote (bare) with the seed, one pool copy cloned from it.
// The project root is the planning folder of the copied tool (git only when `planningGit`).
function project(tasks = [], { planningGit = false, developers } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't281-'));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'research', 'daily'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 2, path: 'full', kind: 'product', status: 'in-progress', ...t })).join('\n') + '\n');
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', heavySlots: 2, pool: { ...cfg.pool, dir: 'pool', copies: ['wcx'] },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] } });
  if (developers !== undefined) cfg.developers = developers;
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const write = (cwd, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); } };
  const commit = (cwd, files, msg, env = {}) => {
    write(cwd, files); gitIn(cwd, 'add', ...Object.keys(files));
    const r = spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), 'commit', '-q', '-m', msg], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
    assert.equal(r.status, 0, r.stderr);
  };
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  gitIn(seed, 'init', '-q', '-b', 'main'); commit(seed, SEED, 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wc = path.join(tmp, 'pool', 'wcx'); gitIn(tmp, 'clone', '-q', 'remote.git', wc); for (const [k, v] of Object.entries(ID)) gitIn(wc, 'config', k, v);
  // The planning repo: its own history at the project root (product clones under it stay untracked)
  let n = 0;
  if (planningGit) { gitIn(tmp, 'init', '-q', '-b', 'main'); commit(tmp, { 'state/BRIEF.md': 'brief\n' }, '[coordinator] init'); }
  const planningCommit = (msg, env = {}) => commit(tmp, { [`state/c${++n}.md`]: `${n}\n` }, msg, env);
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100' };
  const team = (...a) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const row = (id) => fs.readFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((t) => t.id === id);
  const note = (id) => { const f = path.join(tmp, 'tracking', 'notes', `${id}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  const remoteMain = () => gitIn(tmp, '--git-dir', path.join(tmp, 'remote.git'), 'rev-parse', 'main').stdout.trim();
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(tmp, 'store', 'state.json'), 'utf8')); } catch { return {}; } };
  const start = (name, ...a) => { const r = team('agent', 'start', name, '--role', 'developer', ...a); assert.equal(r.status, 0, r.out); };
  return { tmp, wc, team, row, status: (id) => row(id)?.status, commit, planningCommit, note, remoteMain, state, start,
    done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

// The landings cell of the metrics table: "prod / impr" of the one row (--days 1 or the session window)
function landings(r) {
  assert.equal(r.status, 0, r.out);
  const rows = r.stdout.split('\n').filter((l) => /^\| /.test(l) && !/^\| (Day|Window) /.test(l) && !/^\|---/.test(l));
  assert.equal(rows.length, 1, r.out);
  const cells = rows[0].split('|').map((c) => c.trim()); return { landings: cells[2], share: cells[3] };
}
const IMPR = ['T-225', 'T-271', 'T-272', 'T-275', 'T-276', 'T-277', 'T-278'].map((id) => ({ id, title: id, kind: 'improvement', status: 'merged', owner: 'dev2', reviewer: 'dev3' }));
// The live subjects of the three patch-flow landings (planning ae827b9, 6e7dcb4, cdf0efb)
const APPLY = {
  'T-271': '[coordinator] T-271: apply approved patch 1d134054 (land/claim/stop copy rules, guard minors)',
  'T-272': '[coordinator] T-272: apply approved patch cfe36515 (TESTS-by-another rule, own path deps, agent book)',
  'T-275': '[coordinator] T-275: apply approved patch c2274a19 (TESTS rule gaps, note headers, case-blind owner)',
};
const ago = (ms) => { const d = new Date(Date.now() - ms).toISOString(); return { GIT_AUTHOR_DATE: d, GIT_COMMITTER_DATE: d }; };

// ================================================================ 1. metrics counts patch-flow landings
test('T-281 metrics: the three patch-flow applies (T-271, T-272, T-275) count as improvement landings, next to a product landing', () => {
  const p = project([...IMPR, { id: 'T-010', title: 'p', kind: 'product', status: 'merged', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }], { planningGit: true });
  try {
    for (const s of Object.values(APPLY)) p.planningCommit(s);
    p.commit(p.wc, { 'crates/acme-kernel/src/a.rs': 'a\n' }, 'Land T-010: kernel a'); gitIn(p.wc, 'push', '-q', 'origin', 'HEAD:main');
    const m = landings(p.team('metrics', '--days', '1'));
    assert.equal(m.landings, '1 / 3', 'prod / impr'); assert.equal(m.share, '75%');
  } finally { p.done(); }
});

test('T-281 metrics: only the coordinator\'s apply commits count (other coordinator commits, other prefixes, reverts, a body line do not)', () => {
  const p = project(IMPR, { planningGit: true });
  try {
    p.planningCommit(APPLY['T-272']);
    p.planningCommit('[coordinator] T-225: register Write/Edit scratch-root guard (owner approved)');
    p.planningCommit('[dev2] T-276: apply approved patch abcd1234 (not the coordinator)');
    p.planningCommit(`Revert "[coordinator] T-277: apply approved patch abcd1234 (x)"`);
    p.planningCommit('[coordinator] T-278: notes\n\n[coordinator] T-278: apply approved patch abcd1234 (in the body only)');
    p.planningCommit('[coordinator] T-278: applying the approved patch later (wording)');
    const m = landings(p.team('metrics', '--days', '1'));
    assert.equal(m.landings, '0 / 1', 'only T-272 counts'); assert.equal(m.share, '100%');
  } finally { p.done(); }
});

test('T-281 metrics: a task applied twice in the window (recut patch) is one landing', () => {
  const p = project(IMPR, { planningGit: true });
  try {
    p.planningCommit(APPLY['T-271']); p.planningCommit('[coordinator] T-271: apply approved patch 9f9f9f9f (recut, second-round review)');
    p.planningCommit(APPLY['T-275']);
    assert.equal(landings(p.team('metrics', '--days', '1')).landings, '0 / 2');
  } finally { p.done(); }
});

test('T-281 metrics: the kind comes from the row (a patch-flow apply of a non-improvement row is not an improvement landing)', () => {
  const p = project([...IMPR, { id: 'T-030', title: 'x', kind: 'product', status: 'merged', owner: 'dev1', reviewer: 'dev2' }], { planningGit: true });
  try {
    p.planningCommit(APPLY['T-271']); p.planningCommit('[coordinator] T-030: apply approved patch 12345678 (docs)');
    assert.equal(landings(p.team('metrics', '--days', '1')).landings, '1 / 1');
  } finally { p.done(); }
});

test('T-281 metrics: the window holds — an apply before the session start counts in --days 1, not in the session', () => {
  const p = project(IMPR, { planningGit: true });
  try {
    p.planningCommit(APPLY['T-271'], ago(2 * HOUR));
    assert.equal(p.team('session', 'start').status, 0);
    spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 1100)']); // commit times are whole seconds
    p.planningCommit(APPLY['T-272']);
    assert.equal(landings(p.team('metrics')).landings, '0 / 1', 'session: T-272 only');
    assert.equal(landings(p.team('metrics', '--days', '1')).landings, '0 / 2', 'last day: both');
  } finally { p.done(); }
});

test('T-281 metrics guard: no planning git (a tar copy) → no error, product landings still counted', () => {
  const p = project([{ id: 'T-010', title: 'p', kind: 'product', status: 'merged', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }]);
  try {
    p.commit(p.wc, { 'crates/acme-kernel/src/a.rs': 'a\n' }, 'Land T-010: kernel a'); gitIn(p.wc, 'push', '-q', 'origin', 'HEAD:main');
    assert.equal(landings(p.team('metrics', '--days', '1')).landings, '1 / 0');
  } finally { p.done(); }
});

// ================================================================ 2. land: own-task check ignores letter case
const APPROVED = { id: 'T-001', title: 'kernel work', area: 'kernel', owner: 'dev1', reviewer: 'dev2', status: 'approved' };
// The owner's branch pushed and checked out in an unclaimed copy: without the own-task check, land would merge it.
function ownersBranch(p) {
  gitIn(p.wc, 'checkout', '-q', '-b', 'T-001-x', 'origin/main');
  p.commit(p.wc, { 'crates/acme-kernel/src/t001.rs': 'x\n' }, '[dev1] T-001: work'); gitIn(p.wc, 'push', '-q', '-u', 'origin', 'T-001-x');
}
for (const by of ['DEV1', 'Dev1', 'dev1 ']) {
  test(`T-281 land: the owner as --by ${JSON.stringify(by)} → "nobody lands their own task", main unchanged, still approved`, () => {
    const p = project([APPROVED]);
    try {
      ownersBranch(p); const before = p.remoteMain();
      const r = p.team('land', 'T-001', '--wc', 'wcx', '--by', by);
      assert.notEqual(r.status, 0, r.out); assert.match(r.out, /own task/, r.out);
      assert.equal(p.remoteMain(), before, 'nothing pushed to main'); assert.equal(p.status('T-001'), 'approved');
      assert.doesNotMatch(p.note('T-001'), /LANDED/i, 'no landed note');
    } finally { p.done(); }
  });
}

// ================================================================ 3. note: --by must be a configured agent name
for (const by of ['dev9', 'dev0', 'po', 'owner', 'nobody', 'devx']) {
  test(`T-281 note: --by ${by} (not a configured agent) → refused, nothing written`, () => {
    const p = project([{ id: 'T-001', title: 'kernel work', area: 'kernel', owner: 'dev1', reviewer: 'dev3' }]);
    try {
      const r = p.team('note', 'T-001', '--by', by, '--kind', 'evidence', 'some text');
      assert.notEqual(r.status, 0, r.out); assert.match(r.out, new RegExp(by), 'the refusal names the flag value');
      assert.equal(p.note('T-001'), '', 'no note file content');
    } finally { p.done(); }
  });
}

test('T-281 note: the names follow config (developers = 2 → dev3 refused, dev2 written)', () => {
  const p = project([{ id: 'T-001', title: 'kernel work', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }], { developers: 2 });
  try {
    assert.notEqual(p.team('note', 'T-001', '--by', 'dev3', '--kind', 'evidence', 'x').status, 0, 'dev3 is beyond the count');
    const ok = p.team('note', 'T-001', '--by', 'dev2', '--kind', 'evidence', 'y'); assert.equal(ok.status, 0, ok.out);
    assert.doesNotMatch(p.note('T-001'), /· dev3 ·/);
  } finally { p.done(); }
});

test('T-281 note guard: every configured name writes (dev1..dev4 and each role key of config models)', () => {
  const p = project([{ id: 'T-001', title: 'kernel work', area: 'kernel', owner: 'dev1', reviewer: 'dev3' }]);
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(p.tmp, 'config', 'team.json'), 'utf8'));
    const names = [...Array.from({ length: cfg.developers }, (_, i) => `dev${i + 1}`), ...Object.keys(cfg.models).filter((k) => k !== 'developer')];
    assert.ok(names.includes('coordinator') && names.includes('product-owner') && names.includes('qa'), names.join(','));
    for (const n of names) { const r = p.team('note', 'T-001', '--by', n, '--kind', 'evidence', `by ${n}`); assert.equal(r.status, 0, `${n}: ${r.out}`); }
  } finally { p.done(); }
});

const RED = 'Red: on <base> + tests patch: 3 red (a, b, c), 4 green guards';
const T2 = { id: 'T-001', title: 'kernel work', area: 'kernel', owner: 'dev1', reviewer: 'dev3' };
const claimOf = (p, holder, id) => { p.start(holder, '--task', id); return p.team('pool', 'claim', '--holder', holder, '--task', id); };

test('T-281 TESTS: a TESTS block by dev9 through `team note` → refused; the owner\'s claim still refused (says TESTS)', () => {
  const p = project([T2]);
  try {
    assert.notEqual(p.team('note', 'T-001', '--by', 'dev9', '--kind', 'tests', `Tests.\n${RED}`).status, 0);
    const c = claimOf(p, 'dev1', 'T-001'); assert.notEqual(c.status, 0, c.out); assert.match(c.out, /TESTS/);
  } finally { p.done(); }
});

test('T-281 TESTS: a TESTS block by an unknown name already in the note file (written before the rule) does not count', () => {
  const p = project([T2]);
  try {
    fs.mkdirSync(path.join(p.tmp, 'tracking', 'notes'), { recursive: true });
    fs.writeFileSync(path.join(p.tmp, 'tracking', 'notes', 'T-001.md'), `# T-001 notes (append-only, newest last)\n\n### 2026-12-07 10:00 · dev9 · TESTS\nTests first.\n${RED}\n`);
    const c = claimOf(p, 'dev1', 'T-001'); assert.notEqual(c.status, 0, c.out); assert.match(c.out, /TESTS/);
  } finally { p.done(); }
});

test('T-281 TESTS guard: the same block by dev2 (configured, not the owner) counts → the owner claims', () => {
  const p = project([T2]);
  try {
    assert.equal(p.team('note', 'T-001', '--by', 'dev2', '--kind', 'tests', `Tests.\n${RED}`).status, 0);
    const c = claimOf(p, 'dev1', 'T-001'); assert.equal(c.status, 0, c.out);
  } finally { p.done(); }
});

// ================================================================ 4. self-review in another letter case (T-275 finding 1)
for (const by of ['DEV1', 'Dev1']) {
  test(`T-281 review: the owner reviews as --by ${by} → "nobody reviews their own task", no REVIEW block written`, () => {
    const p = project([{ ...T2, status: 'in-review' }]);
    try {
      const r = p.team('note', 'T-001', '--by', by, '--kind', 'review', 'Result: approved\nran x');
      assert.notEqual(r.status, 0, r.out); assert.match(r.out, /reviews their own task/, r.out);
      assert.doesNotMatch(p.note('T-001'), /REVIEW/, 'no REVIEW block'); assert.equal(p.status('T-001'), 'in-review');
    } finally { p.done(); }
  });
}

test('T-281 review guard: the assigned reviewer approves (status moves)', () => {
  const p = project([{ ...T2, status: 'in-review' }]);
  try {
    const r = p.team('note', 'T-001', '--by', 'dev3', '--kind', 'review', 'Result: approved\nran x'); assert.equal(r.status, 0, r.out);
    assert.equal(p.status('T-001'), 'approved');
  } finally { p.done(); }
});

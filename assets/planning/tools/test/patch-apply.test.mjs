// T-370 (D-091 b): `team patch apply T-NNN --by coordinator` replaces the hand apply of D-074. Written before the build
// by the test writer (D-017 A4, D-085), from D-091's decision, failure modes and test strategy and the CLI surface only.
// Hermetic (D-089): a fixture planning folder (fixturePlan) made into a scratch git repo; its tools/test/ is cut to a
// tiny suite so `node --test tools/test/` inside the apply is quick; every patch is cut in that repo.
//   Before the lock: an improvement row; its newest REVIEW block starts `Result: approved` and is not the owner's;
//   tracking/patches/T-NNN.patch (and -tests.patch when present) match the sha256 in the BUILD note; tools/, config/,
//   rules/ clean; `git apply --check` passes (else -R --check passes = "already applied"; else "stale, recut").
//   A patch touching config/**, tools/lib/store.mjs or tools/lib/run-guard.mjs needs `Activation: quiet` in the BUILD
//   note (missing = refused; run-guard: D-091 A2, runCmd starts it from disk per check, so it is a late read);
//   a quiet patch is applied only with no slot and no hand-off mark held (the holders are printed).
//   Under the `landing` lock (holder coordinator, meta {task, kind:'apply'}): git apply, node --test tools/test/, commit
//   by path titled `[coordinator] T-NNN: apply approved patch`; red tests = git apply -R, clean, {ok:false}, non-zero,
//   nothing committed. Lock released in both outcomes. Log `applies` {task, waitedMs, heldMs, ok}.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   P1 The BUILD note is the newest block by the row's owner of kind EVIDENCE or BUILD (house practice writes
//      EVIDENCE); it names each file with its full 64-hex sha256 on one line: `<path> ... sha256 <hex>`.
//   P2 T-NNN.patch is the whole change (tests included, as every patch so far); T-NNN-tests.patch, when present, is
//      only checked against its sha, never applied a second time.
//   P3 "Not the owner's" = the REVIEW block's author is not the row owner (any letter case).
//   P4 Every refusal exits non-zero and leaves HEAD, tools/, config/, rules/ as they were and no landing lock behind.
//   P6 (D-091 A1) The approved REVIEW block must stand after the sha block (file order; notes are append-only): an
//      owner EVIDENCE/BUILD block after the approval is refused as "recut after review: needs a new review".
//   P5 The apply runs the patched repo's own `node --test tools/test/` with the caller's environment (the probe test
//      in the patch reads TEAM_STATE_DIR and T370_PROBE).
// Not tested here: the lease lost mid-apply (exit 8); a kill between `git apply` and the commit (doctor line); the
// `-R` revert itself failing; two applies racing (the lock covers it).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fixturePlan } from './helpers/plan.mjs';

const ID = { 'user.name': 't', 'user.email': 't@t' };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const OK_TEST = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n";
// written by the patched suite while `node --test` runs inside the apply: the store's locks at that moment
const PROBE = "import test from 'node:test';\nimport fs from 'node:fs';\nimport path from 'node:path';\n"
  + "test('probe', () => { let s = {}; try { s = JSON.parse(fs.readFileSync(path.join(process.env.TEAM_STATE_DIR, 'state.json'), 'utf8')); } catch {} fs.writeFileSync(process.env.T370_PROBE, JSON.stringify(s.locks || {})); });\n";
const FAILING = PROBE.replace("test('probe'", "test('probe-then-fail'").replace(/\}\);\n$/, "throw new Error('red on purpose'); });\n");

function repo({ kind = 'improvement', owner = 'dev1' } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't370p-')));
  fixturePlan(tmp);
  const git = (...a) => spawnSync('git', a, { cwd: tmp, encoding: 'utf8' });
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { developers: 4, remote: 'remote.git', heavySlots: 2, pool: { ...cfg.pool, dir: 'pool', copies: [] }, cargo: { jobs: 2, configRoots: [] } });
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
  fs.rmSync(path.join(tmp, 'tools', 'test'), { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, 'tools', 'test')); fs.writeFileSync(path.join(tmp, 'tools', 'test', 'ok.test.mjs'), OK_TEST);
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), JSON.stringify({ id: 'T-900', title: 'tool work', kind, tier: 2, path: 'full', area: '', owner, reviewer: 'dev2', tester: 'dev3', status: 'approved' }) + '\n');
  fs.mkdirSync(path.join(tmp, 'tracking', 'patches'), { recursive: true });
  git('init', '-q', '-b', 'main'); for (const [k, v] of Object.entries(ID)) git('config', k, v);
  git('add', '.'); git('commit', '-q', '-m', 'fixture');
  const probe = path.join(tmp, 'probe.json'); // outside tools/config/rules; ignored by the cleanliness rule
  // NODE_TEST_CONTEXT from this runner would turn the apply's own `node --test` into a silent child run
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'state', 'store'), TEAM_WAIT_POLL_MS: '100', T370_PROBE: probe }; delete env.NODE_TEST_CONTEXT;
  const team = (...a) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 180_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const write = (files) => { for (const [f, c] of Object.entries(files)) { const p = path.join(tmp, f); if (c === null) fs.rmSync(p, { force: true }); else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); } } };
  const read = (f) => fs.readFileSync(path.join(tmp, f), 'utf8');
  // Cut a patch: change the files, diff, put the tree back exactly.
  const cut = (files) => {
    write(files); git('add', '--', ...Object.keys(files));
    const d = git('diff', '--cached', '--', ...Object.keys(files)).stdout; git('reset', '-q', '--hard', 'HEAD');
    assert.ok(d.startsWith('diff --git'), `patch cut: ${d.slice(0, 200)}`); return d;
  };
  const commitAll = (msg) => { git('add', '.'); return git('commit', '-q', '-m', msg); };
  const head = () => git('rev-parse', 'HEAD').stdout.trim();
  const subject = () => git('log', '-1', '--format=%s').stdout.trim();
  const dirty = () => git('status', '--porcelain', '--', 'tools', 'config', 'rules').stdout.trim();
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(tmp, 'state', 'store', 'state.json'), 'utf8')); } catch { return { locks: {}, slots: [] }; } };
  const readLog = (name) => { const f = path.join(tmp, 'state', 'logs', `${name}.jsonl`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  const probed = () => (fs.existsSync(probe) ? JSON.parse(fs.readFileSync(probe, 'utf8')) : null);
  return { tmp, env, git, team, write, read, cut, commitAll, head, subject, dirty, state, readLog, probed, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

const TESTS_BLOCK = '### 2026-12-08 10:00 · dev3 · TESTS\nTests first.\nRed: 2 red on base\n';
const buildBlock = ({ by = 'dev1', kind = 'EVIDENCE', patchSha, testsSha, activation = 'Activation: none: no command changes behaviour.', at = '11:00' }) =>
  `### 2026-12-08 ${at} · ${by} · ${kind}\nPatch: tracking/patches/T-900.patch sha256 ${patchSha}${testsSha ? `\nTests patch: tracking/patches/T-900-tests.patch sha256 ${testsSha}` : ''}\n${activation}\nSuite: node --test tools/test/ green.\n`;
const reviewBlock = (by = 'dev2', result = 'approved', at = '12:00') => `### 2026-12-08 ${at} · ${by} · REVIEW\nResult: ${result}\nRan: the suite.\n`;
const notes = (...blocks) => `# T-900 notes (append-only, newest last)\n\n${blocks.join('\n')}`;

// Lay a patch + notes in the repo and commit them (tracking only), so the tree starts clean.
function stage(p, patch, { tests, build = {}, review = [reviewBlock()], extra = [] } = {}) {
  p.write({ 'tracking/patches/T-900.patch': patch, ...(tests ? { 'tracking/patches/T-900-tests.patch': tests } : {}) });
  p.write({ 'tracking/notes/T-900.md': notes(TESTS_BLOCK, buildBlock({ patchSha: sha(patch), testsSha: tests ? sha(tests) : undefined, ...build }), ...review, ...extra) });
  assert.equal(p.commitAll('stage T-900').status, 0);
}
const apply = (p, by = 'coordinator') => p.team('patch', 'apply', 'T-900', ...(by ? ['--by', by] : []));
const GOOD = { 'tools/lib/t900.mjs': 'export const T900 = 1;\n', 'tools/test/probe.test.mjs': PROBE };
// P4: a refusal leaves everything as it was
function refused(p, r, what) {
  assert.notEqual(r.status, 0, `${what}: should be refused: ${r.out}`);
  assert.ok(!fs.existsSync(path.join(p.tmp, 'tools', 'lib', 't900.mjs')), `${what}: nothing applied`);
  assert.equal(p.state().locks?.landing, undefined, `${what}: no landing lock left behind`);
}

// ================================================================ the happy path, under the landing lock

test('patch apply: approved improvement patch → applied, suite run under the landing lock, one commit by path, lock free, logged', () => {
  const p = repo();
  try {
    stage(p, p.cut(GOOD)); const before = p.head();
    const r = apply(p); assert.equal(r.status, 0, r.out);
    assert.equal(p.read('tools/lib/t900.mjs'), GOOD['tools/lib/t900.mjs']);
    assert.equal(p.subject(), '[coordinator] T-900: apply approved patch', 'the title metrics counts');
    assert.equal(p.git('rev-parse', 'HEAD~1').stdout.trim(), before, 'exactly one new commit');
    assert.deepEqual(p.git('show', '--name-only', '--format=', 'HEAD').stdout.split('\n').filter(Boolean).sort(), Object.keys(GOOD).sort(), 'committed by path: the patch files only');
    assert.equal(p.dirty(), '', 'tools/config/rules clean after');
    const held = p.probed(); assert.ok(held, 'the patched suite ran inside the apply');
    assert.ok(held.landing, `landing lock held while the tests ran: ${JSON.stringify(held)}`);
    assert.equal(held.landing.holder, 'coordinator'); assert.equal(held.landing.task, 'T-900'); assert.equal(held.landing.kind, 'apply');
    assert.equal(p.state().locks?.landing, undefined, 'released after');
    const a = p.readLog('applies'); assert.equal(a.length, 1, JSON.stringify(a));
    assert.equal(a[0].task, 'T-900'); assert.equal(a[0].ok, true); assert.equal(typeof a[0].waitedMs, 'number'); assert.equal(typeof a[0].heldMs, 'number');
  } finally { p.done(); }
});

test('patch apply: red tests → reverted (git apply -R), tree clean, nothing committed, {ok:false}, non-zero; lock held during and free after', () => {
  const p = repo();
  try {
    stage(p, p.cut({ 'tools/lib/t900.mjs': 'export const T900 = 1;\n', 'tools/test/bad.test.mjs': FAILING })); const before = p.head();
    const r = apply(p); assert.notEqual(r.status, 0, r.out);
    assert.equal(p.head(), before, 'nothing committed');
    assert.equal(p.dirty(), '', 'paths verified clean');
    assert.ok(!fs.existsSync(path.join(p.tmp, 'tools', 'lib', 't900.mjs')) && !fs.existsSync(path.join(p.tmp, 'tools', 'test', 'bad.test.mjs')), 'patch reverted');
    const held = p.probed(); assert.ok(held?.landing, 'landing lock held while the red suite ran');
    assert.equal(p.state().locks?.landing, undefined, 'released after a red run too');
    const a = p.readLog('applies'); assert.equal(a.length, 1); assert.equal(a[0].ok, false); assert.equal(a[0].task, 'T-900');
  } finally { p.done(); }
});

test('patch apply: a landing that holds the lock first → apply waits for it, then applies; waitedMs shows the wait', () => {
  const p = repo();
  try {
    stage(p, p.cut(GOOD));
    const store = path.join(p.tmp, 'tools', 'lib', 'store.mjs');
    const hold = spawnSync(process.execPath, ['--input-type=module', '-e', `const s = await import(${JSON.stringify(store)}); if (!s.acquireLock('landing', 'dev4', 4000, { task: 'T-901' })) process.exit(3);`], { cwd: p.tmp, env: p.env, encoding: 'utf8' });
    assert.equal(hold.status, 0, `lock taken for the test: ${hold.stderr}`);
    const r = apply(p); assert.equal(r.status, 0, r.out);
    assert.equal(p.subject(), '[coordinator] T-900: apply approved patch');
    const a = p.readLog('applies'); assert.equal(a.length, 1); assert.ok(a[0].waitedMs >= 2000, `waited for the landing: ${a[0].waitedMs}`);
  } finally { p.done(); }
});

// ================================================================ refusals before the lock

test('patch apply: coordinator only', () => {
  const p = repo();
  try { stage(p, p.cut(GOOD)); for (const by of ['dev2', 'dev1', '']) refused(p, apply(p, by), `by "${by}"`); } finally { p.done(); }
});

test('patch apply: refused unless the newest REVIEW is `Result: approved` by someone other than the owner (P3)', () => {
  for (const [what, review] of [
    ['no review', []],
    ['newest review changes-requested', [reviewBlock('dev2', 'approved', '12:00'), reviewBlock('dev4', 'changes-requested', '13:00')]],
    ['only review changes-requested', [reviewBlock('dev2', 'changes-requested')]],
    ['approved by the owner', [reviewBlock('dev1')]],
    ['approved by the owner in another case', [reviewBlock('DEV1')]],
  ]) {
    const p = repo();
    try { stage(p, p.cut(GOOD), { review }); const before = p.head(); refused(p, apply(p), what); assert.equal(p.head(), before, what); } finally { p.done(); }
  }
});

test('patch apply: an owner EVIDENCE block after the approved REVIEW → refused "recut after review", HEAD unchanged (P6, D-091 A1)', () => {
  // a recut: the patch file is the new cut, the newest owner block names its sha, the approval is for the old one
  const p = repo();
  try {
    const old = p.cut(GOOD); const recut = p.cut({ ...GOOD, 'tools/lib/t900.mjs': 'export const T900 = 2;\n' });
    p.write({ 'tracking/patches/T-900.patch': recut,
      'tracking/notes/T-900.md': notes(TESTS_BLOCK, buildBlock({ patchSha: sha(old) }), reviewBlock(), buildBlock({ patchSha: sha(recut), at: '13:00' })) });
    assert.equal(p.commitAll('stage T-900 recut').status, 0); const before = p.head();
    const r = apply(p); refused(p, r, 'recut after review');
    assert.match(r.out, /recut after review/i); assert.match(r.out, /new review/i);
    assert.equal(p.head(), before, 'HEAD unchanged'); assert.equal(p.dirty(), '');
  } finally { p.done(); }
  // the same sha restated by the owner after the approval: the order rule, not the sha, refuses it
  const q = repo();
  try {
    const patch = q.cut(GOOD);
    stage(q, patch, { extra: [buildBlock({ patchSha: sha(patch), at: '13:00' })] }); const before = q.head();
    const r = apply(q); refused(q, r, 'EVIDENCE after review, same sha'); assert.match(r.out, /recut after review/i);
    assert.equal(q.head(), before, 'HEAD unchanged');
  } finally { q.done(); }
  // non-vacuity: a new approved REVIEW after the recut's block → applied (the rule is order, not "any recut")
  const v = repo();
  try {
    const old = v.cut(GOOD); const recut = v.cut({ ...GOOD, 'tools/lib/t900.mjs': 'export const T900 = 2;\n' });
    v.write({ 'tracking/patches/T-900.patch': recut,
      'tracking/notes/T-900.md': notes(TESTS_BLOCK, buildBlock({ patchSha: sha(old) }), reviewBlock(), buildBlock({ patchSha: sha(recut), at: '13:00' }), reviewBlock('dev2', 'approved', '14:00')) });
    assert.equal(v.commitAll('stage T-900 recut reviewed').status, 0);
    const r = apply(v); assert.equal(r.status, 0, r.out);
    assert.equal(v.read('tools/lib/t900.mjs'), 'export const T900 = 2;\n'); assert.equal(v.subject(), '[coordinator] T-900: apply approved patch');
  } finally { v.done(); }
});

test('patch apply: refused on a row that is not an improvement row', () => {
  const p = repo({ kind: 'product' });
  try { stage(p, p.cut(GOOD)); refused(p, apply(p), 'product row'); } finally { p.done(); }
});

test('patch apply: refused when the patch sha256 does not match the BUILD note (patch or -tests.patch)', () => {
  const p = repo();
  try {
    const patch = p.cut(GOOD);
    stage(p, patch, { build: { patchSha: sha(`${patch}x`) } });
    const r = apply(p); refused(p, r, 'patch sha'); assert.match(r.out, /sha/i);
  } finally { p.done(); }
  const q = repo();
  try {
    const patch = q.cut(GOOD); const tests = q.cut({ 'tools/test/probe.test.mjs': PROBE });
    stage(q, patch, { tests, build: { testsSha: sha('something else') } });
    refused(q, apply(q), 'tests patch sha');
  } finally { q.done(); }
});

test('patch apply: a -tests.patch with the right sha is checked, not applied twice (P2)', () => {
  const p = repo();
  try {
    const patch = p.cut(GOOD); const tests = p.cut({ 'tools/test/probe.test.mjs': PROBE });
    stage(p, patch, { tests }); const r = apply(p); assert.equal(r.status, 0, r.out);
    assert.equal(p.subject(), '[coordinator] T-900: apply approved patch');
  } finally { p.done(); }
});

test('patch apply: refused while tools/, config/ or rules/ has an uncommitted change', () => {
  for (const [f, add] of [['tools/lib/areas.mjs', '// dirty\n'], ['config/areas.json', ' '], ['rules/shared.md', '\ndirty\n']]) {
    const p = repo();
    try {
      stage(p, p.cut(GOOD)); fs.appendFileSync(path.join(p.tmp, f), add);
      const r = apply(p); refused(p, r, f); assert.match(r.out, new RegExp(f.split('/')[0]), `${f}: names the dirty place`);
    } finally { p.done(); }
  }
});

test('patch apply: applied twice → "already applied"; a patch that no longer fits → "stale, recut"', () => {
  const p = repo();
  try {
    stage(p, p.cut(GOOD)); assert.equal(apply(p).status, 0);
    const before = p.head(); const r = apply(p);
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /already applied/i); assert.equal(p.head(), before, 'no second commit');
  } finally { p.done(); }
  const q = repo();
  try {
    const first = (s, line) => s.replace(/^[^\n]*/, line); // the same line changed two ways
    const patch = q.cut({ 'tools/lib/areas.mjs': first(q.read('tools/lib/areas.mjs'), '// T-900 line') });
    q.write({ 'tools/lib/areas.mjs': first(q.read('tools/lib/areas.mjs'), "// someone else's line") }); assert.equal(q.commitAll('main moved').status, 0);
    stage(q, patch); const before = q.head(); const r = apply(q);
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /stale/i); assert.match(r.out, /recut/i);
    assert.equal(q.head(), before); assert.equal(q.dirty(), ''); assert.equal(q.state().locks?.landing, undefined);
  } finally { q.done(); }
});

// ================================================================ Activation: quiet

const CONFIG_PATCH = (p) => p.cut({ 'config/team.json': p.read('config/team.json').replace(/\n}\n$/, ',\n  "t900Key": 1\n}\n'), 'tools/test/probe.test.mjs': PROBE });
const STORE_PATCH = (p) => p.cut({ 'tools/lib/store.mjs': `${p.read('tools/lib/store.mjs')}// T-900\n` });

test('patch apply: a patch touching config/** or tools/lib/store.mjs without `Activation: quiet` → refused', () => {
  for (const [what, mk] of [['config', CONFIG_PATCH], ['store.mjs', STORE_PATCH]]) {
    const p = repo();
    try {
      stage(p, mk(p)); const before = p.head(); const r = apply(p);
      assert.notEqual(r.status, 0, `${what}: ${r.out}`); assert.match(r.out, /quiet/, what);
      assert.equal(p.head(), before, what); assert.equal(p.dirty(), '', what);
    } finally { p.done(); }
  }
});

test('patch apply: a quiet patch with nothing held → applied', () => {
  const p = repo();
  try {
    stage(p, CONFIG_PATCH(p), { build: { activation: 'Activation: quiet (config key)' } });
    const r = apply(p); assert.equal(r.status, 0, r.out);
    assert.match(p.read('config/team.json'), /"t900Key": 1/); assert.equal(p.subject(), '[coordinator] T-900: apply approved patch');
  } finally { p.done(); }
});

// a background process that stays alive while the test needs a live holder
const keepAlive = () => spawn('sleep', ['60'], { stdio: 'ignore' });
const waitFor = (fn, ms = 15_000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; spawnSync('sleep', ['0.1']); } return false; };

test('patch apply: a quiet patch while a slot is held → refused, the holder printed, nothing applied', () => {
  const p = repo();
  let slot;
  try {
    stage(p, CONFIG_PATCH(p), { build: { activation: 'Activation: quiet' } }); const before = p.head();
    slot = spawn(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), 'slot', 'busy', '--holder', 'dev4', '--', 'sleep', '60'], { cwd: p.tmp, env: p.env, stdio: 'ignore' });
    assert.ok(waitFor(() => (p.state().slots || []).length > 0), 'slot taken for the test');
    const r = apply(p); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /dev4/, 'names the holder');
    assert.equal(p.head(), before); assert.equal(p.dirty(), ''); assert.doesNotMatch(p.read('config/team.json'), /t900Key/);
  } finally { slot?.kill('SIGKILL'); p.done(); }
});

test('patch apply: a quiet patch while a hand-off mark is held → refused, the holder printed; a non-quiet patch only needs the lock', () => {
  const p = repo();
  const live = keepAlive();
  try {
    const store = path.join(p.tmp, 'tools', 'lib', 'store.mjs');
    const mark = spawnSync(process.execPath, ['--input-type=module', '-e',
      `const s = await import(${JSON.stringify(store)}); if (!s.acquireLock('area-handoff:kernel:T-901', 'dev4', 600000, { task: 'T-901', pid: ${live.pid}, host: ${JSON.stringify(os.hostname())} })) process.exit(3);`], { cwd: p.tmp, env: p.env, encoding: 'utf8' });
    assert.equal(mark.status, 0, mark.stderr);
    stage(p, CONFIG_PATCH(p), { build: { activation: 'Activation: quiet' } }); const before = p.head();
    const r = apply(p); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /dev4|T-901/, 'names the holder');
    assert.equal(p.head(), before); assert.equal(p.dirty(), '');
  } finally { p.done(); }
  const q = repo();
  try { // the same mark held, a patch that is not quiet: applies under the lock alone
    const store = path.join(q.tmp, 'tools', 'lib', 'store.mjs');
    spawnSync(process.execPath, ['--input-type=module', '-e',
      `const s = await import(${JSON.stringify(store)}); s.acquireLock('area-handoff:kernel:T-901', 'dev4', 600000, { task: 'T-901', pid: ${live.pid}, host: ${JSON.stringify(os.hostname())} });`], { cwd: q.tmp, env: q.env });
    stage(q, q.cut(GOOD)); const r = apply(q); assert.equal(r.status, 0, r.out);
  } finally { live.kill('SIGKILL'); q.done(); }
});

// D-091 A2: tools/lib/run-guard.mjs is a late read (every check starts it from disk), so it joins the quiet-derived paths
const GUARD_PATCH = (p) => p.cut({ 'tools/lib/run-guard.mjs': `${p.read('tools/lib/run-guard.mjs')}// T-900\n` });

test('patch apply: a patch touching only tools/lib/run-guard.mjs needs `Activation: quiet`; quiet + a held slot → refused, the holder printed (D-091 A2)', () => {
  for (const [what, build] of [['no Activation line', { activation: 'Tests: as before.' }], ['Activation: none', {}], ['Activation: lock', { activation: 'Activation: lock (guard comment)' }]]) {
    const p = repo();
    try {
      const patch = GUARD_PATCH(p); assert.match(patch, /^diff --git a\/tools\/lib\/run-guard\.mjs b\/tools\/lib\/run-guard\.mjs$/m, 'the patch touches run-guard only');
      assert.equal((patch.match(/^diff --git /gm) || []).length, 1, 'one file');
      stage(p, patch, { build }); const before = p.head(); const r = apply(p);
      assert.notEqual(r.status, 0, `${what}: ${r.out}`); assert.match(r.out, what === 'no Activation line' ? /Activation/ : /quiet/, what);
      if (what !== 'no Activation line') assert.match(r.out, /run-guard/, `${what}: names the path that needs quiet`);
      assert.equal(p.head(), before, what); assert.equal(p.dirty(), '', what); assert.doesNotMatch(p.read('tools/lib/run-guard.mjs'), /T-900/, what);
      assert.equal(p.state().locks?.landing, undefined, `${what}: no landing lock left behind`);
    } finally { p.done(); }
  }
  const p = repo();
  let slot;
  try { // quiet, a slot held: refused before the lock, the holder printed
    stage(p, GUARD_PATCH(p), { build: { activation: 'Activation: quiet (run-guard)' } }); const before = p.head();
    slot = spawn(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), 'slot', 'busy', '--holder', 'dev4', '--', 'sleep', '60'], { cwd: p.tmp, env: p.env, stdio: 'ignore' });
    assert.ok(waitFor(() => (p.state().slots || []).length > 0), 'slot taken for the test');
    const r = apply(p); assert.notEqual(r.status, 0, r.out); assert.match(r.out, /dev4/, 'names the holder');
    assert.equal(p.head(), before); assert.equal(p.dirty(), ''); assert.doesNotMatch(p.read('tools/lib/run-guard.mjs'), /T-900/);
    assert.equal(p.state().locks?.landing, undefined, 'no landing lock left behind');
    slot.kill('SIGKILL'); slot = undefined;
    assert.ok(waitFor(() => { const x = apply(p); return x.status === 0; }, 30_000), 'non-vacuity: quiet with nothing held applies');
    assert.match(p.read('tools/lib/run-guard.mjs'), /\/\/ T-900\n$/); assert.equal(p.subject(), '[coordinator] T-900: apply approved patch');
  } finally { slot?.kill('SIGKILL'); p.done(); }
});

// ================================================================ every path the patch names (dev4 REVIEW 03:22)
// git writes a path with a space as `+++ b/rules/x y.md<TAB>` and a path with a quote or a non-ASCII byte C-quoted
// (`"b/rules/\303\274.md"`). The allow-list (tools/ and config/ only) and the quiet rule hold for those paths too, and
// whatever is applied is committed: tools/, config/ and rules/ are clean after the apply.
const SPACED = 'rules/x y.md';
const QUOTED = ['rules/ü.md', 'rules/q"x.md'];
const quoting = (p) => { assert.equal(p.git('config', 'core.quotePath', 'true').status, 0); }; // git's default, pinned
const names = (p, ...a) => p.git(...a, '-z').stdout.split('\0').filter(Boolean).sort();
const committed = (p) => names(p, 'show', '--name-only', '--format=', 'HEAD');

test('patch apply: a path with a space or a git-quoted path outside tools/ and config/ → refused under `Activation: none`, nothing written', () => {
  for (const [what, extra, header] of [
    ['spaced rules path', [SPACED], /^\+\+\+ b\/rules\/x y\.md\t$/m],
    ['non-ASCII rules path (quoted)', [QUOTED[0]], /^\+\+\+ "b\/rules\/\\303\\274\.md"$/m],
    ['rules path with a quote (quoted)', [QUOTED[1]], /^\+\+\+ "b\/rules\/q\\"x\.md"$/m],
    ['all three at once', [SPACED, ...QUOTED], /^diff --git "a\/rules/m],
  ]) {
    const p = repo();
    try {
      quoting(p);
      const patch = p.cut({ ...GOOD, ...Object.fromEntries(extra.map((f) => [f, `${f}\n`])) });
      assert.match(patch, header, `${what}: the patch carries the header form under test`);
      stage(p, patch); const before = p.head(); const r = apply(p);
      refused(p, r, what); assert.match(r.out, /rules/, `${what}: names the outside path`);
      for (const f of extra) assert.ok(!fs.existsSync(path.join(p.tmp, f)), `${what}: ${f} not written`);
      assert.equal(p.head(), before, what); assert.equal(p.dirty(), '', `${what}: tools/config/rules clean`);
    } finally { p.done(); }
  }
});

test('patch apply: a rename from tools/ into a spaced rules/ path → refused, the tools file kept', () => {
  const p = repo();
  try {
    quoting(p);
    const src = 'tools/lib/areas.mjs'; const body = p.read(src);
    const patch = p.cut({ ...GOOD, [src]: null, 'rules/areas copy.mjs': body });
    assert.match(patch, /^rename to rules\/areas copy\.mjs$/m, 'git cut it as a rename');
    stage(p, patch); const before = p.head(); const r = apply(p);
    refused(p, r, 'rename into rules'); assert.match(r.out, /rules/);
    assert.equal(p.read(src), body, 'tools file untouched'); assert.ok(!fs.existsSync(path.join(p.tmp, 'rules', 'areas copy.mjs')));
    assert.equal(p.head(), before); assert.equal(p.dirty(), '');
  } finally { p.done(); }
});

test('patch apply: a rename from a spaced rules/ path into tools/ → refused before any write, the rules file kept, HEAD same, tree clean', () => {
  // numstat names a rename by its new path only; only the reverse read (-R) sees the rules/ source (dev4 REVIEW 03:33)
  const p = repo();
  try {
    quoting(p);
    const src = 'rules/old card.md'; const dst = 'tools/lib/card.md';
    const body = Array.from({ length: 30 }, (_, i) => `card line ${i}: a rule kept in rules/, never moved by a tool patch\n`).join('');
    p.write({ [src]: body }); assert.equal(p.commitAll('seed a spaced rules file').status, 0);
    const patch = p.cut({ ...GOOD, [src]: null, [dst]: body });
    assert.match(patch, /^rename from rules\/old card\.md$/m, 'git cut it as a rename from the spaced rules path');
    assert.match(patch, /^rename to tools\/lib\/card\.md$/m, 'into tools/');
    stage(p, patch); const before = p.head(); const r = apply(p);
    refused(p, r, 'rename from rules'); assert.match(r.out, /rules\/old card\.md/, `names the rules source: ${r.out}`);
    assert.doesNotMatch(r.out, /committed @/, 'refused before the apply, not caught after the commit');
    assert.equal(p.read(src), body, 'rules file kept'); assert.ok(!fs.existsSync(path.join(p.tmp, dst)), 'nothing written into tools/');
    assert.equal(p.head(), before, 'HEAD same'); assert.equal(p.dirty(), '', 'tools/config/rules clean');
    assert.deepEqual(names(p, 'status', '--porcelain', '--untracked-files=all', '--', 'tools', 'config', 'rules'), [], 'no untracked leftovers');
  } finally { p.done(); }
});

test('patch apply: a spaced or quoted config/ path needs `Activation: quiet` (refused under `Activation: none`)', () => {
  for (const f of ['config/a b.json', 'config/ä.json']) {
    const p = repo();
    try {
      quoting(p);
      stage(p, p.cut({ ...GOOD, [f]: '{}\n' })); const before = p.head(); const r = apply(p);
      refused(p, r, f); assert.match(r.out, /quiet/, `${f}: names quiet`);
      assert.ok(!fs.existsSync(path.join(p.tmp, f)), `${f} not written`);
      assert.equal(p.head(), before, f); assert.equal(p.dirty(), '', f);
    } finally { p.done(); }
  }
});

test('patch apply: spaced and quoted paths it may apply are all committed; tools/, config/, rules/ clean after the commit', () => {
  // non-vacuity for the refusals above, and "commit by path" for every path the patch names
  for (const [what, files, activation] of [
    ['spaced + quoted tools paths, Activation: none', { 'tools/lib/t 900.mjs': 'export const A = 1;\n', 'tools/lib/ö900.mjs': 'export const B = 1;\n', 'tools/lib/q"900.mjs': 'export const C = 1;\n' }, undefined],
    ['spaced + quoted config paths, Activation: quiet', { 'config/a b.json': '{}\n', 'config/ä.json': '{}\n' }, 'Activation: quiet (config files)'],
  ]) {
    const p = repo();
    try {
      quoting(p);
      const all = { ...GOOD, ...files };
      stage(p, p.cut(all), activation ? { build: { activation } } : {}); const before = p.head();
      const r = apply(p); assert.equal(r.status, 0, `${what}: ${r.out}`);
      for (const [f, c] of Object.entries(files)) assert.equal(p.read(f), c, `${what}: ${f} applied`);
      assert.equal(p.subject(), '[coordinator] T-900: apply approved patch', what);
      assert.equal(p.git('rev-parse', 'HEAD~1').stdout.trim(), before, `${what}: one commit`);
      assert.deepEqual(committed(p), Object.keys(all).sort(), `${what}: every patched path in the commit, nothing else`);
      assert.equal(p.dirty(), '', `${what}: tools/config/rules clean after the commit`);
      assert.deepEqual(names(p, 'status', '--porcelain', '--untracked-files=all', '--', 'tools', 'config', 'rules'), [], `${what}: no untracked leftovers`);
    } finally { p.done(); }
  }
});

test('patch apply: a rename inside tools/ → the old path is deleted in the same commit; tree clean, nothing left to restore (T-381)', () => {
  // T-349's apply (before T-370) committed a rename's new path only: the old fixture stayed deleted in the working
  // tree, uncommitted, and was restored from git by hand (2026-12-08 night pause).
  const p = repo();
  try {
    const old = 'tools/test/fixtures/old.jsonl'; const moved = 'tools/test/fixtures/planning/tracking/old.jsonl';
    const body = '{"id":"T-001"}\n'.repeat(20);
    p.write({ [old]: body }); assert.equal(p.commitAll('fixture file').status, 0);
    const patch = p.cut({ ...GOOD, [old]: null, [moved]: body });
    assert.match(patch, /^rename from tools\/test\/fixtures\/old\.jsonl$/m, 'git cut it as a rename');
    stage(p, patch); const before = p.head();
    const r = apply(p); assert.equal(r.status, 0, r.out);
    assert.equal(p.git('rev-parse', 'HEAD~1').stdout.trim(), before, 'one commit');
    assert.deepEqual(names(p, 'show', '--name-only', '--no-renames', '--format=', 'HEAD'), [...Object.keys(GOOD), old, moved].sort(), 'both sides of the rename committed');
    assert.equal(p.git('cat-file', '-e', `HEAD:${old}`).status, 128, 'old path gone from HEAD');
    assert.equal(p.git('show', `HEAD:${moved}`).stdout, body, 'new path in HEAD');
    assert.deepEqual(names(p, 'status', '--porcelain', '--untracked-files=all', '--', 'tools', 'config', 'rules'), [], 'no deleted-but-uncommitted file');
  } finally { p.done(); }
});

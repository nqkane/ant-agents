// Tool lifecycle fixes (T-028): extra task paths, hand-off and landing refusals, dead slot holders, note and verdict
// parsing, token counts, read-only roles, nightly show, wait. Each test runs a copied tool on a throwaway project.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as areasLib from '../lib/areas.mjs';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });

// A project: tools + config + a task list, product remote (bare) with one commit, pool copy wcx cloned from it.
function project(tasks = [], cfgPatch = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-'));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 1, path: 'light', kind: 'product', status: 'in-progress', ...t })).join('\n') + '\n');
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', heavySlots: 1, pool: { ...cfg.pool, dir: 'pool', copies: ['wcx'] },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] } }, cfgPatch);
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  gitIn(seed, 'init', '-q', '-b', 'main');
  for (const f of ['Cargo.toml', 'Cargo.lock', 'deny.toml', 'crates/acme-kernel/src/lib.rs']) { fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true }); fs.writeFileSync(path.join(seed, f), 'base\n'); }
  gitIn(seed, 'add', '.'); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wc = path.join(tmp, 'pool', 'wcx'); gitIn(tmp, 'clone', '-q', 'remote.git', wc);
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100' };
  const team = (...a) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const status = (id) => /\[([a-z-]+)\]/.exec(team('task', 'show', id).stdout)?.[1];
  const commit = (cwd, files, msg) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); } gitIn(cwd, 'add', ...Object.keys(files)); gitIn(cwd, 'commit', '-q', '-m', msg); };
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(tmp, 'store', 'state.json'), 'utf8')); } catch { return {}; } };
  return { tmp, wc, env, team, status, commit, state, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test('extra paths: exact files only, coordinator only; boundary honours them', () => {
  const areas = areasLib.load(JSON.parse(fs.readFileSync(path.join(SRC, 'config', 'areas.json'), 'utf8')));
  const kernel = (files, extra) => areasLib.boundary(files, 'kernel', areas, extra);
  assert.deepEqual(kernel(['Cargo.lock'], 'Cargo.lock,deny.toml').outside, []);
  assert.deepEqual(kernel(['Cargo.lock', 'deny.toml'], ['Cargo.lock', 'deny.toml']).outside, []);
  assert.deepEqual(kernel(['Cargo.toml'], 'Cargo.lock,deny.toml').outside.map((x) => x.file), ['Cargo.toml'], 'a file not listed stays outside');
  assert.deepEqual(kernel(['Cargo.lock'], '').outside.map((x) => x.file), ['Cargo.lock'], 'no extra paths: unchanged rule');
  for (const bad of ['crates/**', '*.lock', 'a/{b,c}', '/etc/passwd', '../x', 'a/./b', 'docs/', 'C:/x']) assert.ok(areasLib.badExtraPath(bad), bad);
  assert.equal(areasLib.badExtraPath('crates/acme-io/Cargo.toml'), null);
});

test('extra paths through the tool: set, shown, hand-off accepts listed files and refuses the rest', () => {
  const p = project([{ id: 'T-001', title: 'pin move', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }]);
  try {
    assert.match(p.team('task', 'set', 'T-001', 'paths=Cargo.lock').out, /only by the coordinator/);
    assert.match(p.team('task', 'set', 'T-001', 'paths=Cargo.lock', '--by', 'dev1').out, /only by the coordinator/);
    assert.match(p.team('task', 'set', 'T-001', 'paths=*.lock', '--by', 'coordinator').out, /no globs/);
    assert.equal(p.team('task', 'set', 'T-001', 'paths=Cargo.lock, deny.toml', '--by', 'coordinator').status, 0);
    assert.match(p.team('task', 'show', 'T-001').stdout, /extra files \(coordinator\): Cargo\.lock deny\.toml/);

    gitIn(p.wc, 'checkout', '-q', '-b', 'T-001-pin');
    p.commit(p.wc, { 'Cargo.lock': 'new\n', 'crates/acme-kernel/src/lib.rs': 'new\n', 'Cargo.toml': 'new\n' }, 'x');
    const refused = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(refused.status, 0); assert.match(refused.out, /Cargo\.toml {2}\(area deps\)/);
    assert.doesNotMatch(refused.out, /Cargo\.lock {2}\(area/, 'the listed file is not reported');
    assert.match(refused.out, /extra files allowed for T-001: Cargo\.lock, deny\.toml/);

    gitIn(p.wc, 'reset', '-q', '--hard', 'origin/main');
    p.commit(p.wc, { 'Cargo.lock': 'new\n', 'deny.toml': 'new\n', 'crates/acme-kernel/src/lib.rs': 'new\n' }, 'y');
    // T-414 (D-101 item 5): a tier 1 row whose diff is tier 2 is refused at hand-off (exit 7), no longer raised there
    const low = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(low.status, 7, low.out); assert.match(low.out, /tier 2 > task tier 1/); assert.equal(p.status('T-001'), 'in-progress');
    assert.equal(p.team('task', 'set', 'T-001', 'tier=2', '--by', 'coordinator').status, 0);
    const ok = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(ok.status, 0, ok.out); assert.equal(p.status('T-001'), 'in-review');
  } finally { p.done(); }
});

test('hand-off refuses a detached HEAD', () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }]);
  try {
    gitIn(p.wc, 'checkout', '-q', '--detach');
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0); assert.match(r.out, /detached HEAD/);
    assert.equal(p.status('T-001'), 'in-progress');
  } finally { p.done(); }
});

test('land: a merge conflict puts the copy back on its branch, clean; a pool name resolves', () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', owner: 'dev1', reviewer: 'dev2', status: 'approved' }]);
  try {
    // the root Cargo.lock: the one file the overlap check leaves out (D-086 3a), so the merge itself meets the conflict
    gitIn(p.wc, 'checkout', '-q', '-b', 'T-001-x'); p.commit(p.wc, { 'Cargo.lock': 'branch\n' }, 'branch');
    // an identity, as pool claim sets one: without it the merge stops on that before it reaches the conflict (T-071)
    for (const [k, v] of Object.entries(ID)) gitIn(p.wc, 'config', k, v);
    const other = path.join(p.tmp, 'other'); gitIn(p.tmp, 'clone', '-q', 'remote.git', other);
    p.commit(other, { 'Cargo.lock': 'main\n' }, 'main moved'); gitIn(other, 'push', '-q', 'origin', 'HEAD:main');
    const r = p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2');
    assert.equal(r.status, 6, r.out); assert.match(r.out, /merge conflict/);
    assert.equal(gitIn(p.wc, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'T-001-x');
    assert.equal(gitIn(p.wc, 'status', '--porcelain').stdout, '', 'no conflict left in the copy');
    assert.ok(!fs.existsSync(path.join(p.wc, '.git', 'MERGE_HEAD')));
    assert.equal(gitIn(p.wc, 'branch', '--list', 'land/*').stdout, '', 'no land/ branch left');
    assert.equal(p.state().locks?.landing, undefined, 'landing lock released');
    assert.equal(p.status('T-001'), 'changes-requested', 'a conflict sends the row back (D-086 3c)');
  } finally { p.done(); }
});

// Holds a slot from a run whose parent is gone (setsid + background), so init reaps it once killed, as for a real
// agent's run; returns the tool process id the store recorded.
function holdSlot(p, holder) {
  const tool = path.join(p.tmp, 'tools', 'team.mjs');
  spawnSync('setsid', ['bash', '-c', `"${process.execPath}" "${tool}" slot hold --holder ${holder} -- sleep 30 >/dev/null 2>&1 &`], { cwd: p.tmp, env: p.env });
  const t0 = Date.now(); let s;
  while (!(s = (p.state().slots || []).find((x) => x.holder === holder))) { if (Date.now() - t0 > 10_000) throw new Error('slot never taken'); spawnSync('sleep', ['0.1']); }
  return { pid: s.pid };
}
// A crash: the tool process dies without its finally block (SIGKILL), then its command
const killed = (c) => {
  const kids = spawnSync('pgrep', ['-P', String(c.pid)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);
  process.kill(c.pid, 'SIGKILL'); kids.forEach((k) => { try { process.kill(k, 'SIGKILL'); } catch {} });
  const t0 = Date.now(); while (Date.now() - t0 < 5000) { try { process.kill(c.pid, 0); spawnSync('sleep', ['0.05']); } catch { return; } }
  throw new Error('holder still alive');
};

test('slots: a killed holder frees its slot at the next poll; status shows only live holders; doctor flags then clears', () => {
  const p = project();
  try {
    const a = holdSlot(p, 'h1');
    assert.match(p.team('status').stdout, /Slots 1\/1 \(h1:hold\)/);
    killed(a);
    assert.equal(p.state().slots.length, 1, 'the dead run never released it');
    assert.match(p.team('status').stdout, /Slots 0\/1 ·/, 'status counts live holders only');
    const t0 = Date.now(); const r = p.team('slot', 'next', '--holder', 'h2', '--', 'echo', 'got it');
    assert.equal(r.status, 0, r.out); assert.match(r.stdout, /got it/);
    assert.doesNotMatch(r.stdout, /waiting for a heavy-run slot/, 'got the slot on the first poll');
    assert.ok(Date.now() - t0 < 3000);

    const b = holdSlot(p, 'h3'); killed(b);
    const d = p.team('doctor').stdout;
    assert.match(d, new RegExp(`slot of h3 \\(hold\\) freed: process ${b.pid} is gone`));
    assert.equal(p.state().slots.length, 0, 'doctor cleared it');
    assert.doesNotMatch(p.team('doctor').stdout, /freed/, 'flagged once');

    const live = holdSlot(p, 'h4');
    try { assert.doesNotMatch(p.team('doctor').stdout, /freed/, 'a live holder is kept'); assert.equal(p.state().slots.length, 1); } finally { killed(live); }
  } finally { p.done(); }
});

test('slot --wc runs the command in the named copy, quoting kept', () => {
  const p = project();
  try {
    // a pool copy runs a slot only for its holder (D-085 item 4a)
    assert.equal(p.team('agent', 'start', 'h', '--role', 'developer').status, 0); assert.equal(p.team('pool', 'claim', '--holder', 'h').status, 0);
    const r = p.team('slot', 'x', '--holder', 'h', '--wc', 'wcx', '--', 'bash', '-c', 'pwd && echo "a  b"');
    assert.equal(r.status, 0, r.out); assert.equal(r.stdout.trim(), `${fs.realpathSync(p.wc)}\na  b`);
    assert.notEqual(p.team('slot', 'x', '--holder', 'h', '--wc', 'nope-not-here', '--', 'true').status, 0);
  } finally { p.done(); }
});

test('note: empty body and unknown flags refused, never waits on an open stdin; --stdin reads it', async () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }]);
  try {
    assert.match(p.team('note', 'T-001', '--by', 'dev1', '--kind', 'evidence').out, /empty body/);
    assert.match(p.team('note', 'T-001', '--by', 'dev1', '--kind', 'evidence', '--text', 'hi').out, /unknown flag --text/);
    // stdin held open by the caller: the old tool blocked here forever
    const code = await new Promise((res) => {
      const c = spawn(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), 'note', 'T-001', '--by', 'dev1', '--kind', 'evidence'], { cwd: p.tmp, env: p.env, stdio: ['pipe', 'ignore', 'ignore'] });
      const t = setTimeout(() => { c.kill('SIGKILL'); res('hung'); }, 5000); c.on('exit', (n) => { clearTimeout(t); res(n); });
    });
    assert.equal(code, 1);
    const piped = spawnSync(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), 'note', 'T-001', '--by', 'dev1', '--kind', 'evidence', '--stdin'], { cwd: p.tmp, env: p.env, input: 'from stdin\n', encoding: 'utf8' });
    assert.equal(piped.status, 0, piped.stderr);
    assert.match(fs.readFileSync(path.join(p.tmp, 'tracking', 'notes', 'T-001.md'), 'utf8'), /EVIDENCE\nfrom stdin/);
  } finally { p.done(); }
});

test('verdicts: "Result: PASS" and "Result: accepted" move the status like the bare words', () => {
  const p = project([{ id: 'T-001', title: 'a', status: 'merged' }, { id: 'T-002', title: 'b', status: 'merged' }, { id: 'T-003', title: 'c', status: 'merged' }]);
  try {
    p.team('note', 'T-001', '--by', 'qa', '--kind', 'qa', 'Result: PASS. checked x'); assert.equal(p.status('T-001'), 'qa-passed');
    p.team('note', 'T-002', '--by', 'qa', '--kind', 'qa', 'PASS'); assert.equal(p.status('T-002'), 'qa-passed');
    p.team('note', 'T-003', '--by', 'qa', '--kind', 'qa', 'Result: FAIL: y'); assert.equal(p.status('T-003'), 'qa-failed');
    p.team('note', 'T-001', '--by', 'product-owner', '--kind', 'acceptance', 'Result: accepted. tried x'); assert.equal(p.status('T-001'), 'accepted');
    p.team('note', 'T-002', '--by', 'product-owner', '--kind', 'acceptance', 'Result: PASS'); assert.equal(p.status('T-002'), 'accepted');
  } finally { p.done(); }
});

test('verdicts: a SKIP or other first line moves nothing', () => {
  const p = project([{ id: 'T-001', title: 'a', status: 'merged' }]);
  try {
    p.team('note', 'T-001', '--by', 'qa', '--kind', 'qa', 'SKIP: tooling'); assert.equal(p.status('T-001'), 'merged');
    p.team('note', 'T-001', '--by', 'qa', '--kind', 'qa', 'Result: passable'); assert.equal(p.status('T-001'), 'merged');
  } finally { p.done(); }
});

test('agent stop: zero refused, unknown warns with the share; read-only roles get no clone', () => {
  const p = project();
  try {
    p.team('agent', 'start', 'd', '--role', 'developer');
    for (const bad of [['--tokens', '0'], ['--tokens', '00'], ['--tokens', '-5']]) assert.match(p.team('agent', 'stop', 'd', ...bad).out, /--tokens N/, bad.join(' '));
    const u = p.team('agent', 'stop', 'd', '--tokens', 'unknown'); assert.equal(u.status, 0); assert.match(u.stderr, /without a token count \(1\/1 runs .* = 100%; target ≤5%\)/);
    p.team('agent', 'start', 'e', '--role', 'qa'); p.team('agent', 'stop', 'e', '--tokens', '1000');
    assert.match(p.team('cost', '--days', '7').stdout, /1 without a token count = 50%, OVER the 5% target/);

    assert.match(p.team('agent', 'start', 'tl', '--role', 'tech-lead', '--wc', 'wcx').out, /read-only role/);
    p.team('agent', 'start', 'tl', '--role', 'tech-lead');
    assert.match(p.team('pool', 'claim', '--holder', 'tl').out, /read-only role/);
    assert.match(p.team('pool', 'claim', '--holder', 'product-owner').out, /read-only role/);
    assert.equal(p.state().claims?.wcx, undefined, 'no copy claimed');
    p.team('agent', 'start', 'q', '--role', 'qa');
    assert.match(p.team('pool', 'claim', '--holder', 'q').stdout, /wc=/, 'qa still gets a copy');
  } finally { p.done(); }
});

test('nightly show reads the result and never runs; a bare nightly is refused', () => {
  const p = project([], {});
  try {
    const cfgFile = path.join(p.tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    const ran = path.join(p.tmp, 'ran'); cfg.commands.nightly = `touch ${ran}`; fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    assert.match(p.team('nightly', 'show').stdout, /^nightly unknown/);
    assert.notEqual(p.team('nightly').status, 0); assert.notEqual(p.team('nightly', 'shwo').status, 0);
    assert.ok(!fs.existsSync(ran), 'no run started');
    assert.equal(p.team('nightly', 'run').status, 0); assert.ok(fs.existsSync(ran));
    assert.match(p.team('nightly', 'show').stdout, /^nightly green @ [0-9a-f]{10}/);
  } finally { p.done(); }
});

test('wait: by PID and by agent, bounded by a timeout', () => {
  const p = project();
  try {
    const s = spawn('sleep', ['1']); const t0 = Date.now();
    const r = p.team('wait', '--pid', String(s.pid)); assert.equal(r.status, 0, r.out); assert.ok(Date.now() - t0 >= 500, 'waited for it');
    p.team('agent', 'start', 'w', '--role', 'developer');
    const to = p.team('wait', '--agent', 'w', '--timeout', '0.01'); assert.equal(to.status, 4); assert.match(to.out, /timed out/);
    p.team('agent', 'stop', 'w', '--tokens', '5');
    assert.equal(p.team('wait', '--agent', 'w').status, 0);
    assert.notEqual(p.team('wait').status, 0); assert.notEqual(p.team('wait', '--pid', 'abc').status, 0);
  } finally { p.done(); }
});

test('find: special characters match literally', () => {
  const p = project();
  try {
    fs.writeFileSync(path.join(p.tmp, 'tracking', 'x.md'), 'see f(a.b) here\nsee fXaYb) here\n');
    const r = p.team('find', 'f(a.b)', '--in', 'live'); assert.equal(r.status, 0, r.out);
    assert.match(r.stdout, /x\.md:1:/); assert.doesNotMatch(r.stdout, /x\.md:2:/);
  } finally { p.done(); }
});

// ---------------------------------------------------------------- T-071: T-028 review follow-ups
const alive = (pid) => {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^\d+ \(.*\) Z/s.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
};
const until = (ok, ms, what) => { const t0 = Date.now(); while (!ok()) { if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`); spawnSync('sleep', ['0.1']); } };

test('slot: a killed tool takes its command and the command\'s children with it (no run outlives its slot)', () => {
  const p = project();
  const grand = path.join(p.tmp, 'grand.pid');
  try {
    // the command starts a child of its own (as cargo starts rustc), then waits
    fs.writeFileSync(path.join(p.tmp, 'run.sh'), `sleep 60 & echo $! > "${grand}"; wait\n`);
    const tool = path.join(p.tmp, 'tools', 'team.mjs');
    spawnSync('setsid', ['bash', '-c', `"${process.execPath}" "${tool}" slot hold --holder h1 -- bash run.sh >/dev/null 2>&1 &`], { cwd: p.tmp, env: p.env });
    until(() => fs.existsSync(grand) && fs.readFileSync(grand, 'utf8').trim() && (p.state().slots || []).length, 10_000, 'run started');
    const toolPid = p.state().slots[0].pid; const g = Number(fs.readFileSync(grand, 'utf8'));
    assert.ok(alive(g), 'the command\'s child runs');
    process.kill(toolPid, 'SIGKILL'); // only the tool: its command is not touched by the test
    try { until(() => !alive(g), 5000, 'child of the killed run ended'); } finally { try { process.kill(g, 'SIGKILL'); } catch {} }
    // a normal run still gives the command's exit status and output
    const r = p.team('slot', 'x', '--holder', 'h2', '--', 'bash', '-c', 'echo out; exit 3');
    assert.equal(r.status, 3, r.out); assert.match(r.stdout, /^out$/m);
  } finally { p.done(); }
});

test('land: a merge that fails for another reason than a conflict says so, with git\'s reason', () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', owner: 'dev1', reviewer: 'dev2', status: 'approved' }]);
  try {
    gitIn(p.wc, 'checkout', '-q', '-b', 'T-001-x'); p.commit(p.wc, { 'crates/acme-kernel/src/lib.rs': 'branch\n' }, 'branch');
    gitIn(p.wc, 'config', 'user.useConfigOnly', 'true'); // no identity anywhere: the merge commit cannot be written
    const env = { ...p.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
    for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete env[k];
    const r = spawnSync(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), 'land', 'T-001', '--wc', 'wcx', '--by', 'dev2'], { cwd: p.tmp, env, encoding: 'utf8' });
    const out = `${r.stdout}${r.stderr}`;
    assert.notEqual(r.status, 0); assert.notEqual(r.status, 6, 'not the conflict exit code');
    assert.doesNotMatch(out, /merge conflict/); assert.match(out, /merge failed \(not a conflict\)/); assert.match(out, /identity|who you are/i);
    assert.equal(gitIn(p.wc, 'rev-parse', '--abbrev-ref', 'HEAD').stdout.trim(), 'T-001-x', 'copy back on its branch');
    assert.equal(p.status('T-001'), 'approved');
  } finally { p.done(); }
});

test('task set paths=: a folder of the product is refused, a file or a new file is accepted', () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }]);
  try {
    for (const folder of ['crates', 'crates/acme-kernel']) {
      const r = p.team('task', 'set', 'T-001', `paths=Cargo.lock,${folder}`, '--by', 'coordinator');
      assert.notEqual(r.status, 0, folder); assert.match(r.out, new RegExp(`${folder}: a folder`));
    }
    assert.equal(p.team('task', 'set', 'T-001', 'paths=Cargo.lock,crates/acme-kernel/src/lib.rs,new-file.toml', '--by', 'coordinator').status, 0);
  } finally { p.done(); }
});

test('pool release: by copy, or every copy of --holder; never "released undefined"', () => {
  const p = project();
  try {
    p.team('agent', 'start', 'dev1', '--role', 'developer'); // a claim needs a running agent (D-041)
    assert.match(p.team('pool', 'claim', '--holder', 'dev1').stdout, /wc=/);
    const none = p.team('pool', 'release'); assert.notEqual(none.status, 0); assert.doesNotMatch(none.out, /undefined/);
    const other = p.team('pool', 'release', '--holder', 'dev9'); assert.notEqual(other.status, 0); assert.match(other.out, /dev9 holds no copy/);
    assert.ok(p.state().claims.wcx, 'still held');
    const r = p.team('pool', 'release', '--holder', 'dev1'); assert.equal(r.status, 0, r.out); assert.match(r.stdout, /released wcx \(dev1\)/);
    assert.equal(p.state().claims.wcx, undefined);
    p.team('pool', 'claim', '--holder', 'dev1');
    assert.match(p.team('pool', 'release', 'wcx', '--holder', 'dev2').out, /wcx is held by dev1/);
    assert.match(p.team('pool', 'release', 'nope').out, /no copy "nope"/);
    assert.match(p.team('pool', 'release', 'wcx', '--holder', 'dev1').stdout, /released wcx \(dev1\)/); // a bare <wc>: T-080
    const again = p.team('pool', 'release', 'wcx'); assert.equal(again.status, 0); assert.match(again.stdout, /wcx was not claimed/);
  } finally { p.done(); }
});

test('--help prints the command\'s usage and exits 0, also with stdin held open', async () => {
  const p = project();
  try {
    const run = (...a) => new Promise((res) => {
      let out = ''; const c = spawn(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), ...a], { cwd: p.tmp, env: p.env, stdio: ['pipe', 'pipe', 'pipe'] });
      c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
      const t = setTimeout(() => { c.kill('SIGKILL'); res({ code: 'hung', out }); }, 5000); c.on('exit', (code) => { clearTimeout(t); res({ code, out }); });
    });
    for (const a of [['note', '--help'], ['note', 'T-001', '--help'], ['note', '-h']]) {
      const r = await run(...a); assert.equal(r.code, 0, `${a.join(' ')}: ${r.out}`); assert.match(r.out, /^ {2}note <id> --by A --kind K/m); assert.doesNotMatch(r.out, /^ {2}status /m, 'only that command');
    }
    const s = await run('pool', '--help'); assert.equal(s.code, 0); assert.match(s.out, /pool claim --holder A/);
    const passed = p.team('slot', 'x', '--holder', 'h', '--', 'echo', '--help'); assert.equal(passed.stdout.trim(), '--help', 'after --: the command\'s own');
  } finally { p.done(); }
});

test('task show: the check line is the command the gate runs; AREA.md only when the area has one', () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel' }, { id: 'T-002', title: 'y', area: 'platform' }],
    { commands: { install: '', handoff: 'bash scripts/check.sh --area {dir}', gate: 'bash scripts/check.sh --area {dir}', nightly: 'true' } });
  try {
    const k = p.team('task', 'show', 'T-001').stdout;
    assert.match(k, /check: bash scripts\/check\.sh --area crates\/acme-kernel/); assert.doesNotMatch(k, /check\.sh(?! --area)|acme-kernel\/check\.sh/);
    assert.match(k, /no AREA\.md in crates\/acme-kernel on main/);
    assert.match(p.team('task', 'show', 'T-002').stdout, /check: bash scripts\/check\.sh(?! --area)/, 'platform: the full gate, no --area');
    const other = path.join(p.tmp, 'other'); gitIn(p.tmp, 'clone', '-q', 'remote.git', other);
    p.commit(other, { 'crates/acme-kernel/AREA.md': '# kernel brief\n' }, 'brief'); gitIn(other, 'push', '-q', 'origin', 'HEAD:main');
    const k2 = p.team('task', 'show', 'T-001').stdout;
    assert.match(k2, /--- crates\/acme-kernel\/AREA\.md \(main\)\n# kernel brief/); assert.doesNotMatch(k2, /no AREA\.md/);
  } finally { p.done(); }
});

// Reviewer's addition (dev3): the same for a check the tool runs itself (hand-off, gate, nightly), not only a slot run
test('land: a tool killed during the gate takes the gate command and its children with it', () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', tier: 2, owner: 'dev1', reviewer: 'dev2', status: 'approved' }],
    { commands: { install: '', handoff: 'true', gate: 'sleep 60 & echo $! > ../../grand.pid; wait', nightly: 'true' } });
  const grand = path.join(p.tmp, 'grand.pid');
  try {
    gitIn(p.wc, 'checkout', '-q', '-b', 'T-001-x'); p.commit(p.wc, { 'crates/acme-kernel/src/lib.rs': 'branch\n' }, 'branch');
    for (const [k, v] of Object.entries(ID)) gitIn(p.wc, 'config', k, v);
    const tool = path.join(p.tmp, 'tools', 'team.mjs');
    spawnSync('setsid', ['bash', '-c', `"${process.execPath}" "${tool}" land T-001 --wc wcx --by dev2 >/dev/null 2>&1 &`], { cwd: p.tmp, env: p.env });
    until(() => fs.existsSync(grand) && fs.readFileSync(grand, 'utf8').trim() && (p.state().slots || []).length, 10_000, 'gate started');
    const toolPid = p.state().slots[0].pid; const g = Number(fs.readFileSync(grand, 'utf8'));
    assert.ok(alive(g), 'the gate\'s child runs');
    process.kill(toolPid, 'SIGKILL');
    try { until(() => !alive(g), 5000, 'child of the killed gate ended'); } finally { try { process.kill(g, 'SIGKILL'); } catch {} }
  } finally { p.done(); }
});

// ---------------------------------------------------------------- T-080: T-071 review follow-ups
test('slot: what a command leaves running in the background ends when the command exits', () => {
  const p = project();
  const grand = path.join(p.tmp, 'grand.pid');
  try {
    // the command starts a background child and exits at once (no wait); output away, so the tool never waits on a pipe
    const r = p.team('slot', 'x', '--holder', 'h1', '--', 'bash', '-c', `sleep 60 >/dev/null 2>&1 & echo $! > "${grand}"; exit 0`);
    assert.equal(r.status, 0, r.out);
    const g = Number(fs.readFileSync(grand, 'utf8'));
    try { until(() => !alive(g), 3000, 'background child of an ended command ended'); } finally { try { process.kill(g, 'SIGKILL'); } catch {} }
  } finally { p.done(); }
});

test('run-guard: a signal sent to the guard itself ends the command and its children', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  try {
    for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) {
      const grand = path.join(tmp, `${sig}.pid`);
      const guard = spawn(process.execPath, [path.join(SRC, 'tools', 'lib', 'run-guard.mjs'), String(process.pid)],
        { stdio: 'ignore', env: { ...process.env, TEAM_RUN_CMD: `sleep 60 >/dev/null 2>&1 & echo $! > "${grand}"; wait` } });
      const exited = new Promise((res) => guard.on('exit', (code, s) => res({ code, s })));
      const t0 = Date.now(); while (!(fs.existsSync(grand) && fs.readFileSync(grand, 'utf8').trim())) { if (Date.now() - t0 > 10_000) throw new Error('command did not start'); await new Promise((r) => setTimeout(r, 50)); }
      const g = Number(fs.readFileSync(grand, 'utf8'));
      assert.ok(alive(g), `${sig}: the command's child runs`);
      guard.kill(sig); // the guard only: its command group is not touched by the test
      try {
        const t1 = Date.now(); while (alive(g)) { if (Date.now() - t1 > 8000) throw new Error(`${sig}: child still alive after the guard was signalled`); await new Promise((r) => setTimeout(r, 100)); }
      } finally { try { process.kill(g, 'SIGKILL'); } catch {} }
      const { code } = await exited; assert.notEqual(code, 0, `${sig}: a signalled run is not a success`);
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('find: a text that is exactly -h or --help after -- is the text, not a help request', () => {
  const p = project();
  try {
    fs.writeFileSync(path.join(p.tmp, 'tracking', 'x.md'), 'use -h here\nuse --help there\nnothing\n');
    const h = p.team('find', '--in', 'live', '--', '-h'); assert.equal(h.status, 0, h.out); assert.match(h.stdout, /x\.md:1:/); assert.doesNotMatch(h.stdout, /x\.md:3:/);
    const hh = p.team('find', '--', '--help'); assert.equal(hh.status, 0, hh.out); assert.match(hh.stdout, /x\.md:2:/); assert.doesNotMatch(hh.stdout, /x\.md:1:/);
    for (const a of [['find', '-h'], ['find', '--help', '--max', '3']]) {
      const r = p.team(...a); assert.equal(r.status, 0, a.join(' ')); assert.match(r.stdout, /^team find$/m, a.join(' '));
    }
  } finally { p.done(); }
});

// T-114: agents asking for usage with `note T --by A --kind K --help` wrote a note "--help" (7 stray notes in a day).
// Now -h/--help anywhere before -- is a help request and writes nothing; a body of flags only is refused.
const runOpen = (p, input, ...a) => new Promise((res) => { // stdin held open unless input is given (then piped and closed)
  let stdout = '', stderr = ''; const c = spawn(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), ...a], { cwd: p.tmp, env: p.env, stdio: ['pipe', 'pipe', 'pipe'] });
  c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
  if (input !== null) c.stdin.end(input);
  const t = setTimeout(() => { c.kill('SIGKILL'); res({ code: 'hung', stdout, stderr }); }, 5000); c.on('exit', (code) => { clearTimeout(t); res({ code, stdout, stderr }); });
});

test('note: -h/--help anywhere prints usage and writes nothing, never reads stdin', async () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', owner: 'dev1', reviewer: 'dev2', status: 'in-review' }]);
  const file = path.join(p.tmp, 'tracking', 'notes', 'T-001.md');
  try {
    const plain = [['note', '--help'], ['note', 'T-001', '-h'], ['note', 'T-001', '--by', 'dev1', '--help'],
      ['note', 'T-001', '--by', 'dev1', '--kind', 'evidence', '--help'], ['note', 'T-001', '--by', 'dev1', '--kind', 'evidence', '-h'],
      ['note', 'T-001', '--help', '--by', 'dev1', '--kind', 'evidence'], ['note', '-h', 'T-001', '--kind', 'review', '--by', 'dev2']];
    for (const a of plain) {
      const r = await runOpen(p, null, ...a); // stdin left open: a read would hang
      assert.equal(r.code, 0, `${a.join(' ')}: ${r.stdout}${r.stderr}`); assert.match(r.stdout, /^ {2}note <id> --by A --kind K/m, a.join(' '));
    }
    // text or --stdin given with help: help, nothing written, and said so on stderr with a non-zero exit (never silent)
    const lossy = [['note', 'T-001', '--by', 'dev1', '--kind', 'evidence', '--help', 'me'], ['note', 'T-001', '--by', 'dev1', '--kind', 'evidence', 'some text', '-h'],
      ['note', 'T-001', '--by', 'dev2', '--kind', 'review', 'Result: approved', '--help'], ['note', 'T-001', '--by', 'dev1', '--kind', 'evidence', '--help', '--', 'after dashes']];
    for (const a of lossy) {
      const r = await runOpen(p, null, ...a);
      assert.equal(r.code, 2, `${a.join(' ')}: ${r.stdout}${r.stderr}`); assert.match(r.stdout, /^ {2}note <id>/m); assert.match(r.stderr, /nothing (was )?written/, a.join(' '));
    }
    for (const a of [['--stdin', '--help'], ['--help', '--stdin'], ['-h', '--stdin']]) {
      const held = await runOpen(p, null, 'note', 'T-001', '--by', 'dev1', '--kind', 'evidence', ...a);
      assert.equal(held.code, 2, `held ${a}: ${held.stderr}`); assert.match(held.stderr, /stdin (was )?not read/);
      const piped = await runOpen(p, 'piped body\n', 'note', 'T-001', '--by', 'dev1', '--kind', 'evidence', ...a);
      assert.equal(piped.code, 2, `piped ${a}: ${piped.stderr}`); assert.match(piped.stderr, /stdin (was )?not read/); assert.match(piped.stderr, /nothing (was )?written/);
    }
    assert.ok(!fs.existsSync(file), 'no note written by any help request');
    assert.equal(p.status('T-001'), 'in-review', 'status untouched');
  } finally { p.done(); }
});

test('note: a body of flags only is refused, from words, after -- and from stdin', () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', owner: 'dev1', reviewer: 'dev2' }]);
  const file = path.join(p.tmp, 'tracking', 'notes', 'T-001.md');
  try {
    const n = (...a) => p.team('note', 'T-001', '--by', 'dev1', '--kind', 'evidence', ...a);
    for (const a of [['--', '--help'], ['--', '-h'], ['--', '--stdin'], ['--', '--wc', '-x'], ['--', '-- --help'], [' --help '], ['--', '--wc=wc-1'], ['--', '--help\n-h']]) {
      const r = n(...a); assert.notEqual(r.status, 0, JSON.stringify(a)); assert.match(r.stderr, /only flags/, JSON.stringify(a));
    }
    const piped = spawnSync(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), 'note', 'T-001', '--by', 'dev1', '--kind', 'evidence', '--stdin'], { cwd: p.tmp, env: p.env, input: '--help\n', encoding: 'utf8' });
    assert.notEqual(piped.status, 0); assert.match(piped.stderr, /only flags/);
    assert.ok(!fs.existsSync(file), 'nothing written');
    // words beside the flags are a body: written as given
    for (const a of [['--', '--help', 'me'], ['ran -p acme-io --locked'], ['--', '--wc wc-1 was dirty'], ['-'], ['- a list item'], ['--', '---'], ['--', '--']]) {
      const r = n(...a); assert.equal(r.status, 0, `${JSON.stringify(a)}: ${r.out}`);
    }
    assert.match(fs.readFileSync(file, 'utf8'), /EVIDENCE\n--help me\n/);
  } finally { p.done(); }
});

test('note: a verdict line carrying -h/--help is refused, never counted', () => {
  const p = project([{ id: 'T-001', title: 'x', area: 'kernel', owner: 'dev1', reviewer: 'dev2', status: 'in-review' },
    { id: 'T-002', title: 'y', status: 'merged' }, { id: 'T-003', title: 'z', status: 'qa-passed' }]);
  try {
    const cases = [['T-001', 'dev2', 'review', 'Result: approved --help'], ['T-001', 'dev2', 'review', 'Result: approved -h'],
      ['T-001', 'dev2', 'review', 'Result: approved --help\nfindings'], ['T-001', 'dev2', 'review', '--help Result: approved'],
      ['T-002', 'qa', 'qa', 'PASS --help'], ['T-002', 'qa', 'qa', 'Result: FAIL -h'], ['T-003', 'po', 'acceptance', 'accepted --help']];
    for (const [id, by, kind, text] of cases) {
      const r = p.team('note', id, '--by', by, '--kind', kind, text); assert.notEqual(r.status, 0, text); assert.match(r.stderr, /verdict|unknown flag/, text); // a word starting -- is a flag
      const s = spawnSync(process.execPath, [path.join(p.tmp, 'tools', 'team.mjs'), 'note', id, '--by', by, '--kind', kind, '--stdin'], { cwd: p.tmp, env: p.env, input: text, encoding: 'utf8' });
      assert.notEqual(s.status, 0, `stdin ${text}`); assert.match(s.stderr, /verdict/, `stdin ${text}`);
    }
    assert.equal(p.status('T-001'), 'in-review'); assert.equal(p.status('T-002'), 'merged'); assert.equal(p.status('T-003'), 'qa-passed');
    for (const id of ['T-001', 'T-002', 'T-003']) assert.ok(!fs.existsSync(path.join(p.tmp, 'tracking', 'notes', `${id}.md`)), `${id}: nothing written`);
    // other flags on a verdict line stay allowed (QA lines name commands: cargo test -p x --locked)
    assert.equal(p.team('note', 'T-002', '--by', 'qa', '--kind', 'qa', 'PASS: cargo test -p acme-io --locked green').status, 0); assert.equal(p.status('T-002'), 'qa-passed');
    // a help flag on a later line of a verdict note is ordinary text
    assert.equal(p.team('note', 'T-001', '--by', 'dev2', '--kind', 'review', 'Result: approved\nprobed note --help').status, 0); assert.equal(p.status('T-001'), 'approved');
  } finally { p.done(); }
});

test('pool release <wc>: only its holder, or the coordinator with --force', () => {
  const p = project();
  try {
    p.team('agent', 'start', 'dev1', '--role', 'developer'); // a claim needs a running agent (D-041)
    p.team('pool', 'claim', '--holder', 'dev1');
    const bare = p.team('pool', 'release', 'wcx'); assert.notEqual(bare.status, 0); assert.match(bare.out, /held by dev1.*--holder dev1/);
    assert.ok(p.state().claims.wcx, 'still held');
    for (const a of [['--force'], ['--force', '--by', 'dev2'], ['--force', '--by']]) {
      const r = p.team('pool', 'release', 'wcx', ...a); assert.notEqual(r.status, 0, a.join(' ')); assert.ok(p.state().claims.wcx, `${a.join(' ')}: still held`);
    }
    const f = p.team('pool', 'release', 'wcx', '--force', '--by', 'coordinator'); assert.equal(f.status, 0, f.out); assert.match(f.stdout, /released wcx \(dev1\)/);
    assert.equal(p.state().claims.wcx, undefined);
    p.team('pool', 'claim', '--holder', 'dev1');
    assert.match(p.team('pool', 'release', 'wcx', '--holder', 'dev1').stdout, /released wcx \(dev1\)/);
    const free = p.team('pool', 'release', 'wcx'); assert.equal(free.status, 0, free.out); assert.match(free.stdout, /wcx was not claimed/);
  } finally { p.done(); }
});

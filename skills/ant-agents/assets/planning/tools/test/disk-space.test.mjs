// T-393 (D-098 items 1, 2, 4 lib): disk and target/ sizes, target/ cleared at release only when space is short, the
// live-process scan. Written before the build by the test writer (D-017 A4, D-085), from D-098's decision and test
// strategy and the CLI surface only (`doctor`, `clean`, `status`, `pool claim|release`, `agent stop`).
// Real temp git repos and the real store, as pool-claims.test.mjs; a temp folder shaped like /proc for liveIn.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   U1 `usage(p)` and `targetSize(copy)` are exported by tools/lib/disk.mjs; `liveIn` by tools/lib/procs.mjs, or by
//      disk.mjs when there is no procs.mjs (D-098 item 4 allows either).
//   U2 A size or percentage that cannot be read is not a finite number (null/undefined/'unknown'); never a throw.
//      `targetSize(copy)` takes the copy's folder and measures `<copy>/target`.
//   U3 Test seam (as TEAM_STATE_DIR): env TEAM_TEST_DISK_PCT=<n> replaces the measured usedPct of the pool disk in
//      every command (a value that is not a number = unknown); env TEAM_TEST_PROC_ROOT=<dir> replaces '/proc' for the live-process scan.
//   U4 `liveIn(copy, {procRoot, self})` returns null when procRoot does not exist (the caller prints "not checked").
//      "Argument starts with the copy's path" is judged per path component: /pool/wc-ab is not inside /pool/wc-a.
//      A process whose cwd cannot be read is judged by its arguments only; a non-numeric entry is not a process.
//   U5 doctor's disk warning is an issue line (`! `) with the word "disk"; below the line no `! ` line says disk.
//      The pool disk's use is printed as `<n>%` on a non-issue line at any level. "Idle" = not claimed.
//   U6 claim at >= diskWarnPct prints a line with the word "warning"; at >= diskStopPct exits non-zero, takes no
//      claim, and names an idle copy with a target/ to clear. A forced claim is logged in the claims log with `force`.
//   U7 budgets.targetMaxGB may be fractional (tests set it to a few KB).
//   U8 `team status` shows the disk use as `<n>%` and, for a copy with live processes, one line naming the copy with
//      the word "live" and the count.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as disk from '../lib/disk.mjs';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const procs = async () => { try { return await import('../lib/procs.mjs'); } catch { return disk; } };
const tmpdir = (tag) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), tag)));
const put = (p, bytes = 1) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(bytes, 7)); };
const KB = 1024;

// A project: tools + config + task list, a bare product remote (target/ ignored), pool copies cloned from it.
// outside: copies cloned outside the pool folder and linked into it (pool/<c> -> <tmp>/outside/<c>).
function project({ copies = ['wc-a', 'wc-b'], tasks = [], budgets = {}, outside = [] } = {}) {
  const tmp = tmpdir('t393d-');
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'research', 'daily'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 1, path: 'light', kind: 'product', status: 'in-progress', ...t })).join('\n') + '\n');
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', heavySlots: 1, pool: { ...cfg.pool, dir: 'pool', copies },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] } });
  cfg.budgets = { ...cfg.budgets, diskWarnPct: 80, diskStopPct: 90, targetMaxGB: 40, ...budgets };
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  gitIn(seed, 'init', '-q', '-b', 'main');
  for (const f of ['Cargo.toml', '.gitignore']) fs.writeFileSync(path.join(seed, f), f === '.gitignore' ? 'target/\ntarget.removing-*/\n' : 'base\n');
  gitIn(seed, 'add', 'Cargo.toml', '.gitignore'); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  fs.mkdirSync(path.join(tmp, 'pool'));
  const wc = Object.fromEntries(copies.map((c) => {
    const d = path.join(tmp, 'pool', c);
    if (outside.includes(c)) { const real = path.join(tmp, 'outside', c); fs.mkdirSync(path.dirname(real), { recursive: true }); gitIn(tmp, 'clone', '-q', 'remote.git', real); fs.symlinkSync(real, d); }
    else gitIn(tmp, 'clone', '-q', 'remote.git', d);
    return [c, d];
  }));
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100' };
  delete env.TEAM_TEST_DISK_PCT; delete env.TEAM_TEST_PROC_ROOT;
  const tool = path.join(tmp, 'tools', 'team.mjs');
  // pct: the pool disk's use as the tool sees it (U3); undefined = measured
  const teamAt = (pct, ...a) => {
    const e = { ...env }; if (pct !== undefined) e.TEAM_TEST_DISK_PCT = String(pct);
    const r = spawnSync(process.execPath, [tool, ...a], { cwd: tmp, encoding: 'utf8', env: e, timeout: 90_000 }); return { ...r, out: `${r.stdout}${r.stderr}` };
  };
  const team = (...a) => teamAt(undefined, ...a);
  const start = (name, ...a) => { const r = team('agent', 'start', name, '--role', 'developer', ...a); assert.equal(r.status, 0, r.out); };
  const got = (r) => { const m = /wc=(.+)/.exec(r.stdout); return m ? path.basename(m[1].trim()) : null; };
  const stateFile = path.join(tmp, 'store', 'state.json');
  const state = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  const editState = (fn) => { const s = { rev: 0, fence: 0, claims: {}, agents: {}, ...state() }; fn(s); fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s)); };
  const logRows = (name) => { const f = path.join(tmp, 'state', 'logs', `${name}.jsonl`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  // a built target/ in copy c: CACHEDIR.TAG + one file of `bytes`
  const build = (c, bytes = 64 * KB) => { put(path.join(wc[c], 'target', 'CACHEDIR.TAG'), 43); put(path.join(wc[c], 'target', 'debug', 'big.bin'), bytes); };
  const leftovers = (c) => fs.readdirSync(wc[c]).filter((n) => n.startsWith('target.removing-'));
  // a process living in copy c (cwd inside it); killed by done()
  const kids = [];
  const live = (c, sub = '') => { const d = path.join(wc[c], sub); fs.mkdirSync(d, { recursive: true }); const k = spawn('sleep', ['120'], { cwd: d, stdio: 'ignore' }); kids.push(k); return k; };
  const done = () => { kids.forEach((k) => { try { k.kill('SIGKILL'); } catch { /* gone */ } }); fs.rmSync(tmp, { recursive: true, force: true }); };
  return { tmp, wc, env, cfgFile, team, teamAt, start, got, state, editState, logRows, build, leftovers, live, done };
}
const issueLines = (out) => out.split('\n').filter((l) => l.startsWith('! '));
const diskIssue = (out) => issueLines(out).filter((l) => /disk/i.test(l));

// ================================================================ lib: usage, targetSize (item 1)

test('usage(path): totalBytes, freeBytes and usedPct of the file system holding the path', () => {
  assert.equal(typeof disk.usage, 'function', 'disk.mjs exports usage');
  const d = tmpdir('t393u-');
  try {
    const u = disk.usage(d); const st = fs.statfsSync(d);
    assert.equal(u.totalBytes, st.blocks * st.bsize, 'totalBytes from statfs');
    assert.ok(u.freeBytes > 0 && u.freeBytes <= u.totalBytes, `freeBytes ${u.freeBytes}`);
    assert.ok(Number.isFinite(u.usedPct) && u.usedPct >= 0 && u.usedPct <= 100, `usedPct ${u.usedPct}`);
    const df = 100 * (1 - st.bavail / st.blocks); const used = 100 * (1 - st.bfree / st.blocks);
    assert.ok(u.usedPct >= Math.min(df, used) - 1 && u.usedPct <= Math.max(df, used) + 1, `usedPct ${u.usedPct} near statfs (${used.toFixed(1)}..${df.toFixed(1)})`);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('usage(path) of a path that cannot be read: no throw, usedPct unknown (U2)', () => {
  let u; assert.doesNotThrow(() => { u = disk.usage(path.join(os.tmpdir(), `t393-missing-${process.pid}`, 'x')); });
  assert.ok(!Number.isFinite(u?.usedPct), `unknown, not a number: ${JSON.stringify(u)}`);
});

test('targetSize(copy): bytes of <copy>/target (du), at least what was written; unreadable = unknown, never a throw', () => {
  assert.equal(typeof disk.targetSize, 'function', 'disk.mjs exports targetSize');
  const d = tmpdir('t393t-');
  try {
    put(path.join(d, 'wc', 'target', 'debug', 'a.bin'), 200 * KB); put(path.join(d, 'wc', 'target', 'release', 'b.bin'), 100 * KB);
    put(path.join(d, 'wc', 'src', 'not-counted.bin'), 4096 * KB);
    const n = disk.targetSize(path.join(d, 'wc'));
    assert.ok(Number.isFinite(n) && n >= 300 * KB, `target/ size ${n} >= 300 KB`);
    assert.ok(n < 4096 * KB, `only target/ is measured (${n})`);
    let m; assert.doesNotThrow(() => { m = disk.targetSize(path.join(d, 'no-such-copy')); });
    assert.ok(m === 0 || !Number.isFinite(m), `missing copy: 0 or unknown, got ${m}`);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// ================================================================ lib: liveIn (item 4), on a temp folder shaped like /proc

// fake /proc: pid -> { cwd (absolute; may not exist), args, ppid, state }
function fakeProc(root, procsSpec) {
  for (const [pid, p] of Object.entries(procsSpec)) {
    const d = path.join(root, String(pid)); fs.mkdirSync(d, { recursive: true });
    if (p.cwd) fs.symlinkSync(p.cwd, path.join(d, 'cwd'));
    fs.writeFileSync(path.join(d, 'cmdline'), p.args.join('\0') + '\0');
    fs.writeFileSync(path.join(d, 'stat'), `${pid} (${path.basename(p.args[0])}) ${p.state || 'S'} ${p.ppid ?? 1} ${pid} ${pid} 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0\n`);
  }
}
function liveFixture() {
  const t = tmpdir('t393p-'); const pool = path.join(t, 'pool'); const copy = path.join(pool, 'wc-a'); const sib = path.join(pool, 'wc-ab');
  for (const d of [path.join(copy, 'sub'), sib, path.join(t, 'elsewhere')]) fs.mkdirSync(d, { recursive: true });
  const root = path.join(t, 'proc');
  fakeProc(root, {
    1: { cwd: '/', args: ['/sbin/init'], ppid: 0 },
    50: { cwd: path.join(t, 'elsewhere'), args: ['/bin/sh', path.join(copy, 'run-handoff.sh')], ppid: 1 }, // ancestor (arg)
    60: { cwd: copy, args: ['/bin/bash'], ppid: 50 }, // ancestor (cwd)
    100: { cwd: copy, args: ['node', 'team.mjs', 'handoff', '--wc', copy], ppid: 60 }, // self
    200: { cwd: path.join(copy, 'sub'), args: ['cargo', 'test', '--workspace'], ppid: 1 }, // inside by cwd
    201: { cwd: path.join(t, 'elsewhere'), args: [path.join(copy, 'target', 'debug', 'app'), '--x'], ppid: 1 }, // inside by argument
    202: { cwd: sib, args: ['cargo', 'build'], ppid: 1 }, // sibling copy by cwd
    203: { cwd: path.join(t, 'elsewhere'), args: ['tail', '-f', path.join(sib, 'log.txt')], ppid: 1 }, // sibling copy by argument
    204: { cwd: copy, args: ['defunct'], ppid: 1, state: 'Z' }, // zombie
    205: { args: ['kworker', copy], ppid: 1 }, // no cwd link: judged by arguments (U4)
    206: { cwd: path.join(t, 'elsewhere'), args: ['vim', 'notes.txt'], ppid: 1 }, // unrelated
  });
  fs.mkdirSync(path.join(root, 'self')); fs.mkdirSync(path.join(root, 'sys')); // not processes
  return { t, copy, sib, root };
}

test('liveIn: inside by cwd and by argument listed; sibling copy, unrelated, zombie, self and its ancestors not', async () => {
  const { liveIn } = await procs(); assert.equal(typeof liveIn, 'function', 'liveIn exported (procs.mjs or disk.mjs)');
  const f = liveFixture();
  try {
    const l = liveIn(f.copy, { procRoot: f.root, self: 100 });
    assert.ok(Array.isArray(l), `a list: ${JSON.stringify(l)}`);
    assert.deepEqual(l.map((x) => Number(x.pid)).sort((a, b) => a - b), [200, 201, 205]);
    const c200 = l.find((x) => Number(x.pid) === 200); assert.match(c200.cmd, /cargo test --workspace/, 'cmd = the arguments, space-joined');
    // without a self, the ancestors and self are ordinary processes in the copy (the ppid walk is what excludes them)
    const all = liveIn(f.copy, { procRoot: f.root, self: 999999 }).map((x) => Number(x.pid)).sort((a, b) => a - b);
    assert.deepEqual(all, [50, 60, 100, 200, 201, 205], 'self and ancestors are found when not this process');
    // the sibling copy sees its own two and none of wc-a's
    assert.deepEqual(liveIn(f.sib, { procRoot: f.root, self: 100 }).map((x) => Number(x.pid)).sort((a, b) => a - b), [202, 203]);
  } finally { fs.rmSync(f.t, { recursive: true, force: true }); }
});

test('liveIn: the copy given through a link or with a trailing slash is the same copy', async () => {
  const { liveIn } = await procs(); const f = liveFixture();
  try {
    const link = path.join(f.t, 'link-to-wc-a'); fs.symlinkSync(f.copy, link);
    for (const c of [link, `${f.copy}/`]) assert.deepEqual(liveIn(c, { procRoot: f.root, self: 100 }).map((x) => Number(x.pid)).sort((a, b) => a - b), [200, 201, 205], c);
  } finally { fs.rmSync(f.t, { recursive: true, force: true }); }
});

test('liveIn: no /proc (procRoot missing) → null = not checked, never a throw (U4)', async () => {
  const { liveIn } = await procs();
  let r; assert.doesNotThrow(() => { r = liveIn(os.tmpdir(), { procRoot: path.join(os.tmpdir(), `t393-no-proc-${process.pid}`) }); });
  assert.equal(r, null);
});

test('liveIn on the real /proc: a child process with its cwd in the folder is found; this process is not', async (t) => {
  if (!fs.existsSync('/proc/self/stat')) return t.skip('no /proc');
  const { liveIn } = await procs(); const d = tmpdir('t393r-');
  const k = spawn('sleep', ['60'], { cwd: d, stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 200));
    const l = liveIn(d); // defaults: /proc, process.pid
    assert.ok(l.some((x) => Number(x.pid) === k.pid && /sleep/.test(x.cmd)), JSON.stringify(l));
    assert.ok(!l.some((x) => Number(x.pid) === process.pid));
  } finally { k.kill('SIGKILL'); fs.rmSync(d, { recursive: true, force: true }); }
});

// ================================================================ doctor, clean, status (items 1, 2, 4)

test('doctor: 79% no disk issue, the use and each copy\'s target/ printed; 80% an issue naming the idle copy, not the held one', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'] });
  try {
    p.build('wc-a', 512 * KB); p.build('wc-b', 256 * KB);
    p.start('dev1'); assert.equal(p.got(p.teamAt(10, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001')), 'wc-a');
    const low = p.teamAt(79, 'doctor').out;
    assert.deepEqual(diskIssue(low), [], `79%: no disk issue:\n${low}`);
    assert.ok(low.split('\n').some((l) => !l.startsWith('! ') && /\b79(\.\d+)?%/.test(l)), `79% printed as information:\n${low}`);
    for (const c of ['wc-a', 'wc-b']) assert.ok(low.split('\n').some((l) => new RegExp(`\\b${c}\\b`).test(l) && /\d\s*(B|KB|K|KiB|MB|M|MiB|GB|G|GiB)\b/.test(l)), `${c}'s target/ size printed:\n${low}`);
    const high = p.teamAt(80, 'doctor').out; const iss = diskIssue(high);
    assert.equal(iss.length >= 1, true, `80%: a disk issue:\n${high}`);
    assert.match(iss.join('\n'), /\b80(\.\d+)?%/, 'the issue names the use');
    assert.match(iss.join('\n'), /\bwc-b\b/, 'names the largest idle copy');
    assert.doesNotMatch(iss.join('\n'), /\bwc-a\b/, 'a claimed copy is not idle');
    const lower = p.cfgFile; const cfg = JSON.parse(fs.readFileSync(lower, 'utf8')); cfg.budgets.diskWarnPct = 70; fs.writeFileSync(lower, JSON.stringify(cfg));
    assert.ok(diskIssue(p.teamAt(70, 'doctor').out).length >= 1, 'the level comes from budgets.diskWarnPct');
  } finally { p.done(); }
});

test('doctor: no budgets keys → defaults 80 (warn); usage unknown → no issue from a number not read, the line says unknown', () => {
  const p = project();
  try {
    const cfg = JSON.parse(fs.readFileSync(p.cfgFile, 'utf8')); delete cfg.budgets.diskWarnPct; delete cfg.budgets.diskStopPct; delete cfg.budgets.targetMaxGB; fs.writeFileSync(p.cfgFile, JSON.stringify(cfg));
    assert.deepEqual(diskIssue(p.teamAt(79.9, 'doctor').out), []);
    assert.ok(diskIssue(p.teamAt(80, 'doctor').out).length >= 1, 'default warn level 80');
    const u = p.teamAt('unknown', 'doctor').out;
    assert.deepEqual(diskIssue(u), [], `unknown use: no issue:\n${u}`);
    assert.match(u, /unknown/i, 'the disk line says unknown');
  } finally { p.done(); }
});

test('doctor lists a target.removing-<pid> leftover in a copy; clean --yes removes it, keeps target/', () => {
  const p = project();
  try {
    p.build('wc-a'); put(path.join(p.wc['wc-a'], 'target.removing-4242', 'debug', 'half.bin'), 8 * KB);
    const d = p.teamAt(10, 'doctor').out;
    assert.ok(issueLines(d).some((l) => /target\.removing-4242/.test(l) && /wc-a/.test(l)), `doctor names the leftover and its copy:\n${d}`);
    const dry = p.team('clean'); assert.match(dry.out, /target\.removing-4242/, 'clean without --yes lists it');
    assert.ok(fs.existsSync(path.join(p.wc['wc-a'], 'target.removing-4242')), 'dry run keeps it');
    const c = p.team('clean', '--yes'); assert.equal(c.status, 0, c.out);
    assert.deepEqual(p.leftovers('wc-a'), [], 'leftover removed');
    assert.ok(fs.existsSync(path.join(p.wc['wc-a'], 'target', 'CACHEDIR.TAG')), 'target/ itself untouched');
    assert.ok(!issueLines(p.teamAt(10, 'doctor').out).some((l) => /target\.removing/.test(l)), 'doctor clear of it');
  } finally { p.done(); }
});

test('status: the disk percentage, and the live process count of a copy', () => {
  const p = project();
  try {
    const out = p.teamAt(83, 'status').out; assert.match(out, /\b83(\.\d+)?%/, out);
    p.live('wc-a', 'crates');
    const s = p.teamAt(83, 'status').out;
    const line = s.split('\n').find((l) => /\bwc-a\b/.test(l) && /live/i.test(l)); assert.ok(line, `a live line for wc-a:\n${s}`);
    assert.match(line, /\b1\b/, 'one live process');
    const b = s.split('\n').find((l) => /\bwc-b\b/.test(l) && /live/i.test(l)); assert.ok(!b || !/\b[1-9]\d*\s*live|live\D*[1-9]/i.test(b.replace(/wc-b/g, '')), `wc-b has none: ${b}`);
  } finally { p.done(); }
});

// ================================================================ pool claim (item 1)

test('claim at 79%: one line with the disk use and the copy\'s target/ size, no warning', () => {
  const p = project();
  try {
    p.build('wc-a'); p.start('dev1');
    const r = p.teamAt(79, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001'); assert.equal(r.status, 0, r.out);
    assert.equal(p.got(r), 'wc-a');
    assert.match(r.out, /\b79(\.\d+)?%/, `disk use printed:\n${r.out}`);
    assert.doesNotMatch(r.out, /warning/i);
  } finally { p.done(); }
});

test('claim at 80% and 89.9%: claimed with a warning; at 90% refused naming the idle copy to clear, nothing claimed', () => {
  for (const pct of [80, 89.9]) {
    const p = project();
    try {
      p.start('dev1');
      const r = p.teamAt(pct, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001'); assert.equal(r.status, 0, r.out);
      assert.match(r.out, /warning/i, `${pct}%: warning`); assert.equal(p.state().claims['wc-a']?.holder, 'dev1');
    } finally { p.done(); }
  }
  const p = project({ copies: ['wc-a', 'wc-b'] });
  try {
    p.build('wc-b', 512 * KB); p.start('dev1');
    const r = p.teamAt(90, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001');
    assert.notEqual(r.status, 0, `90%: refused:\n${r.out}`);
    assert.match(r.out, /\b90(\.\d+)?%/, 'names the use'); assert.match(r.out, /\bwc-b\b/, 'names the copy whose target/ to clear');
    assert.deepEqual(p.state().claims || {}, {}, 'no claim taken');
    const cfg = JSON.parse(fs.readFileSync(p.cfgFile, 'utf8')); cfg.budgets.diskStopPct = 95; fs.writeFileSync(p.cfgFile, JSON.stringify(cfg));
    assert.equal(p.teamAt(94, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001').status, 0, 'the stop level comes from budgets.diskStopPct');
  } finally { p.done(); }
});

test('claim at 90%: --force --by coordinator claims anyway and is logged; --force without the coordinator is refused', () => {
  const p = project();
  try {
    p.start('dev1');
    const bad = p.teamAt(95, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001', '--force', '--by', 'dev1');
    assert.notEqual(bad.status, 0, bad.out); assert.deepEqual(p.state().claims || {}, {});
    const r = p.teamAt(95, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001', '--force', '--by', 'coordinator');
    assert.equal(r.status, 0, r.out); assert.equal(p.state().claims['wc-a']?.holder, 'dev1');
    assert.ok(p.logRows('claims').some((x) => x.type === 'claim' && x.force), `forced claim logged: ${JSON.stringify(p.logRows('claims'))}`);
  } finally { p.done(); }
});

test('claim with the use unknown: not refused, says unknown', () => {
  const p = project();
  try {
    p.start('dev1');
    const r = p.teamAt('unknown', 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001');
    assert.equal(r.status, 0, r.out); assert.match(r.out, /unknown/i);
  } finally { p.done(); }
});

// ================================================================ release clears target/ only when space is short (item 2)

const claimAndRelease = (p, pct, c = 'wc-a') => {
  p.start('dev1'); assert.equal(p.got(p.teamAt(10, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001')), c);
  const r = p.teamAt(pct, 'pool', 'release', c, '--holder', 'dev1'); assert.equal(r.status, 0, r.out);
  assert.equal(p.state().claims[c], undefined, 'the release stands'); return r;
};

test('release at 79% keeps target/; at 80% removes it whole (no tagless target/, no leftover)', () => {
  const p = project();
  try {
    p.build('wc-a'); claimAndRelease(p, 79);
    assert.ok(fs.existsSync(path.join(p.wc['wc-a'], 'target', 'debug', 'big.bin')), '79%: kept');
    assert.ok(fs.existsSync(path.join(p.wc['wc-a'], 'target', 'CACHEDIR.TAG')));
  } finally { p.done(); }
  const q = project();
  try {
    q.build('wc-a'); claimAndRelease(q, 80);
    assert.ok(!fs.existsSync(path.join(q.wc['wc-a'], 'target')), '80%: target/ removed whole');
    assert.deepEqual(q.leftovers('wc-a'), [], 'no target.removing-* left');
    assert.ok(fs.existsSync(path.join(q.wc['wc-a'], 'Cargo.toml')), 'nothing else removed');
  } finally { q.done(); }
});

test('release with space but target/ over budgets.targetMaxGB removes it; under the cap keeps it', () => {
  const p = project({ budgets: { targetMaxGB: (32 * KB) / 1024 ** 3 } });
  try { p.build('wc-a', 256 * KB); claimAndRelease(p, 10); assert.ok(!fs.existsSync(path.join(p.wc['wc-a'], 'target')), 'over the cap: removed'); } finally { p.done(); }
  const q = project({ budgets: { targetMaxGB: (4096 * KB) / 1024 ** 3 } });
  try { q.build('wc-a', 256 * KB); claimAndRelease(q, 10); assert.ok(fs.existsSync(path.join(q.wc['wc-a'], 'target', 'debug', 'big.bin')), 'under the cap: kept'); } finally { q.done(); }
});

test('release at 85% with a live process in the copy keeps target/ and prints the process', () => {
  const p = project();
  try {
    p.build('wc-a'); const k = p.live('wc-a', 'crates');
    const r = claimAndRelease(p, 85);
    assert.ok(fs.existsSync(path.join(p.wc['wc-a'], 'target', 'debug', 'big.bin')), 'kept: a process lives in the copy');
    assert.match(r.out, new RegExp(`\\b${k.pid}\\b`), `the pid printed:\n${r.out}`); assert.match(r.out, /sleep/);
  } finally { p.done(); }
});

test('agent stop frees a safe copy and clears its target/ at 85%', () => {
  const p = project();
  try {
    p.build('wc-a'); p.start('dev1'); assert.equal(p.got(p.teamAt(10, 'pool', 'claim', '--holder', 'dev1', '--task', 'T-001')), 'wc-a');
    const r = p.teamAt(85, 'agent', 'stop', 'dev1', '--tokens', '1000'); assert.equal(r.status, 0, r.out);
    assert.equal(p.state().claims['wc-a'], undefined, 'freed');
    assert.ok(!fs.existsSync(path.join(p.wc['wc-a'], 'target')), 'target/ removed'); assert.deepEqual(p.leftovers('wc-a'), []);
  } finally { p.done(); }
});

test('release never removes outside the pool: a copy linked to a folder outside it keeps its target/ (realpath check)', () => {
  const p = project({ copies: ['wc-a'], outside: ['wc-a'] });
  try {
    p.build('wc-a'); const real = path.join(p.tmp, 'outside', 'wc-a', 'target', 'debug', 'big.bin'); assert.ok(fs.existsSync(real));
    claimAndRelease(p, 95);
    assert.ok(fs.existsSync(real), 'the target/ outside the pool is untouched');
    assert.deepEqual(fs.readdirSync(path.join(p.tmp, 'outside', 'wc-a')).filter((n) => n.startsWith('target.removing-')), [], 'not renamed either');
  } finally { p.done(); }
});

test('release with target/ removal failing: a warning, the release stands', () => {
  const p = project();
  try {
    p.build('wc-a'); fs.chmodSync(p.wc['wc-a'], 0o555); // the rename out of the copy folder fails
    let r; try { r = claimAndRelease(p, 95); } finally { fs.chmodSync(p.wc['wc-a'], 0o755); }
    assert.match(r.out, /warning/i, r.out);
  } finally { p.done(); }
});

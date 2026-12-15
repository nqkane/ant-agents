// Pool claims track the real user of each copy (T-094, design D-041, incident E-005). Written before the code
// (D-017 A4): each cause C1..C5 has a test that is red on the tool as it was. Real temp git repos, no fake git;
// each test runs a copied tool on a throwaway project with its own store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const DAY = 24 * 3600 * 1000;

// A project: tools + config + task list; a bare product remote with one commit (target/ ignored); every pool copy
// cloned from it, clean, on origin/main.
// hang: a git on PATH that hangs in any copy holding a .hang file (a stuck network mount, a dead lock file)
function project({ copies = ['wc-a', 'wc-b'], tasks = [], hang = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-claims-'));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true }); fs.mkdirSync(path.join(tmp, 'research', 'daily'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 1, path: 'light', kind: 'product', status: 'in-progress', ...t })).join('\n') + '\n');
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', heavySlots: 1, pool: { ...cfg.pool, dir: 'pool', copies },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] } });
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  gitIn(seed, 'init', '-q', '-b', 'main');
  for (const f of ['Cargo.toml', '.gitignore', 'crates/acme-kernel/src/lib.rs']) { fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true }); fs.writeFileSync(path.join(seed, f), f === '.gitignore' ? 'target/\n' : 'base\n'); }
  gitIn(seed, 'add', '.'); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wc = Object.fromEntries(copies.map((c) => { const d = path.join(tmp, 'pool', c); gitIn(tmp, 'clone', '-q', 'remote.git', d); return [c, d]; }));
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100' };
  if (hang) {
    const bin = path.join(tmp, 'fakebin'); fs.mkdirSync(bin); const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ -f "$(pwd -P)/.hang" ]; then exec sleep 60; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
    env.PATH = `${bin}${path.delimiter}${env.PATH}`;
  }
  const tool = path.join(tmp, 'tools', 'team.mjs');
  const team = (...a) => { const r = spawnSync(process.execPath, [tool, ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const teamAsync = (...a) => new Promise((res) => {
    const c = spawn(process.execPath, [tool, ...a], { cwd: tmp, env }); let out = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; }); c.on('exit', (status) => res({ status, out }));
  });
  const status = (id) => /\[([a-z-]+)\]/.exec(team('task', 'show', id).stdout)?.[1];
  const write = (cwd, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); } };
  const commit = (cwd, files, msg) => { write(cwd, files); gitIn(cwd, 'add', ...Object.keys(files)); gitIn(cwd, 'commit', '-q', '-m', msg); };
  const stateFile = path.join(tmp, 'store', 'state.json');
  const state = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  const editState = (fn) => { const s = { rev: 0, fence: 0, claims: {}, agents: {}, ...state() }; fn(s); fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s)); };
  const head = (c) => gitIn(wc[c], 'rev-parse', 'HEAD').stdout.trim();
  const start = (name, ...a) => { const r = team('agent', 'start', name, '--role', 'developer', ...a); assert.equal(r.status, 0, r.out); };
  const claim = (holder, task) => team('pool', 'claim', '--holder', holder, ...(task ? ['--task', task] : []));
  const got = (r) => { const m = /wc=(.+)/.exec(r.stdout); return m ? path.basename(m[1].trim()) : null; };
  // main moves on: a commit pushed from another clone, then fetched into the copy
  const mainMoves = (c) => { const o = path.join(tmp, `o-${Date.now()}`); gitIn(tmp, 'clone', '-q', 'remote.git', o); commit(o, { 'Cargo.toml': `moved ${o}\n` }, 'main moved'); gitIn(o, 'push', '-q', 'origin', 'HEAD:main'); gitIn(wc[c], 'fetch', '-q', 'origin'); };
  const listLine = (c) => team('pool', 'list').stdout.split('\n').find((l) => l.startsWith(`${c}:`)) || '';
  return { tmp, wc, env, team, teamAsync, status, write, commit, state, editState, head, start, claim, got, mainMoves, listLine, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

// ---- one table drives both pool list and pool claim (D-041: no second rule anywhere) -------------------------
// Each case sets up wc-a; wc-b stays clean and unclaimed. free: wc-a is the copy a new claim gets. blocked: unclaimed
// (or its holder gone) and not safe, so claim names it when it skips it.
const CASES = [
  { name: 'clean, on origin/main, never claimed', free: true, setup() {} },
  { name: 'modified tracked file', free: false, blocked: true, files: true, setup(p) { p.write(p.wc['wc-a'], { 'Cargo.toml': 'edited\n' }); } },
  { name: 'staged new file', free: false, blocked: true, files: true, setup(p) { p.write(p.wc['wc-a'], { 'new.rs': 'x\n' }); gitIn(p.wc['wc-a'], 'add', 'new.rs'); } },
  { name: 'untracked file', free: false, blocked: true, files: true, setup(p) { p.write(p.wc['wc-a'], { 'notes.txt': 'wip\n' }); } },
  { name: 'ignored file only (does not count)', free: true, setup(p) { p.write(p.wc['wc-a'], { 'target/debug/x': 'build\n' }); } },
  { name: 'unpushed commit on a branch', free: false, blocked: true, setup(p) { gitIn(p.wc['wc-a'], 'checkout', '-q', '-b', 'T-009-wip'); p.commit(p.wc['wc-a'], { 'Cargo.toml': 'wip\n' }, 'wip'); } },
  { name: 'unpushed commit on main', free: false, blocked: true, setup(p) { p.commit(p.wc['wc-a'], { 'Cargo.toml': 'wip\n' }, 'wip'); } },
  { name: 'released clean, HEAD unchanged since', free: true, setup(p) { p.start('dev0'); assert.equal(p.got(p.claim('dev0')), 'wc-a'); assert.equal(p.team('pool', 'release', '--holder', 'dev0').status, 0); } },
  { name: 'released, then HEAD moved (clean, on origin)', free: false, blocked: true, setup(p) {
    p.start('dev0'); assert.equal(p.got(p.claim('dev0')), 'wc-a'); assert.equal(p.team('pool', 'release', '--holder', 'dev0').status, 0);
    p.mainMoves('wc-a'); gitIn(p.wc['wc-a'], 'checkout', '-q', '--detach', 'origin/main');
  } },
  { name: 'a running agent works in it, unclaimed (pool name)', free: false, setup(p) { p.start('dev9', '--wc', 'wc-a'); } },
  { name: 'a running agent works in it, unclaimed (path form)', free: false, setup(p) { p.start('dev9', '--wc', p.wc['wc-a']); } },
  { name: 'claim past its TTL, holder still running', free: false, setup(p) {
    p.start('dev0'); assert.equal(p.got(p.claim('dev0', 'T-001')), 'wc-a');
    p.editState((s) => { s.claims['wc-a'].expiresAt = Date.now() - 60_000; s.claims['wc-a'].since = Date.now() - 2 * DAY; });
  } },
  { name: 'claim of a holder with no running agent, copy safe', free: true, setup(p) {
    p.editState((s) => { s.claims['wc-a'] = { holder: 'ghost', task: 'T-001', since: Date.now() - DAY, expiresAt: Date.now() + DAY }; });
  } },
  { name: 'claim of a holder with no running agent, copy dirty', free: false, blocked: true, setup(p) {
    p.editState((s) => { s.claims['wc-a'] = { holder: 'ghost', task: 'T-001', since: Date.now() - DAY, expiresAt: Date.now() + DAY }; });
    p.write(p.wc['wc-a'], { 'Cargo.toml': 'edited\n' });
  } },
  { name: 'git fails in the copy', free: false, blocked: true, setup(p) { fs.writeFileSync(path.join(p.wc['wc-a'], '.git', 'HEAD'), 'garbage\n'); } },
];

for (const c of CASES) {
  test(`copy state: ${c.name} → ${c.free ? 'free' : 'not handed out'}; pool list and pool claim agree`, () => {
    const p = project();
    try {
      c.setup(p);
      const line = p.listLine('wc-a');
      if (c.free) assert.match(line, /^wc-a: free/, `pool list: ${line}`);
      else assert.doesNotMatch(line, /^wc-a: free/, `pool list: ${line}`);
      if (c.files) assert.match(line, /blocked.*\b1 file/, `pool list gives the reason and the file count: ${line}`);
      p.start('dev1');
      const r = p.claim('dev1', 'T-002'); assert.equal(r.status, 0, r.out);
      assert.equal(p.got(r), c.free ? 'wc-a' : 'wc-b', r.out);
      if (c.blocked) assert.match(r.out, /wc-a/, 'claim says which copy it skipped');
      assert.equal(p.state().claims[c.free ? 'wc-a' : 'wc-b'].holder, 'dev1');
    } finally { p.done(); }
  });
}

// ---- claim -----------------------------------------------------------------------------------------------
test('C1: a holder that already holds a safe copy gets the same copy with the new task', () => {
  const p = project();
  try {
    p.start('dev1', '--task', 'T-001');
    assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    const r = p.claim('dev1', 'T-002'); assert.equal(r.status, 0, r.out);
    assert.equal(p.got(r), 'wc-a');
    assert.equal(p.state().claims['wc-a'].task, 'T-002', 'the claim names the task the copy is used for now');
    assert.match(p.listLine('wc-a'), /dev1 T-002/);
    assert.equal(Object.keys(p.state().claims).length, 1, 'still one claim');
  } finally { p.done(); }
});

test('C1: the same task again in its own copy with work in it: same copy, no tree check (its own work)', () => {
  const p = project();
  try {
    p.start('dev1', '--task', 'T-001');
    assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    p.write(p.wc['wc-a'], { 'Cargo.toml': 'my own work\n' });
    const r = p.claim('dev1', 'T-001'); assert.equal(r.status, 0, r.out);
    assert.equal(p.got(r), 'wc-a', 'resuming its own task never moves it');
    assert.equal(Object.keys(p.state().claims).length, 1, 'still one claim');
  } finally { p.done(); }
});

test('claim needs an agent start record; claim records the copy on the agent', () => {
  const p = project();
  try {
    const r = p.claim('dev1', 'T-001');
    assert.notEqual(r.status, 0); assert.match(r.out, /agent start/);
    assert.deepEqual(p.state().claims || {}, {}, 'nothing claimed');
    p.start('dev1', '--task', 'T-001');
    assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    assert.equal(path.basename(String(p.state().agents.dev1.wc)), 'wc-a');
  } finally { p.done(); }
});

test('no safe copy: exit 3, every blocked copy listed with its reason; nothing claimed', () => {
  const p = project();
  try {
    p.write(p.wc['wc-a'], { 'Cargo.toml': 'edited\n' });
    p.write(p.wc['wc-b'], { 'a.txt': '1\n', 'b.txt': '2\n' });
    p.start('dev1');
    const r = p.claim('dev1', 'T-001');
    assert.equal(r.status, 3, r.out);
    assert.match(r.out, /wc-a.*1 file/); assert.match(r.out, /wc-b.*2 files/);
    assert.deepEqual(p.state().claims || {}, {});
  } finally { p.done(); }
});

test('two claims at once get two different copies', async () => {
  const p = project();
  try {
    p.start('dev1'); p.start('dev2');
    const [a, b] = await Promise.all([p.teamAsync('pool', 'claim', '--holder', 'dev1'), p.teamAsync('pool', 'claim', '--holder', 'dev2')]);
    assert.equal(a.status, 0, a.out); assert.equal(b.status, 0, b.out);
    const ca = /wc=(.+)/.exec(a.out)[1].trim(); const cb = /wc=(.+)/.exec(b.out)[1].trim();
    assert.notEqual(ca, cb);
    assert.deepEqual(Object.values(p.state().claims).map((x) => x.holder).sort(), ['dev1', 'dev2']);
  } finally { p.done(); }
});

test('a store from before D-041 (no heads, agents without wc) keeps its live claims', () => {
  const p = project();
  try {
    p.editState((s) => {
      s.claims = { 'wc-a': { holder: 'dev1', task: 'T-001', since: Date.now() - 3600_000, expiresAt: Date.now() + DAY } };
      s.agents = { dev1: { role: 'developer', task: 'T-001', wc: '', model: '', since: Date.now() - 3600_000 } };
    });
    assert.match(p.listLine('wc-a'), /dev1 T-001/);
    p.start('dev2');
    assert.equal(p.got(p.claim('dev2', 'T-005')), 'wc-b', 'a live claim is not handed out');
    assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a', 'its holder keeps it');
    assert.equal(p.state().claims['wc-a'].holder, 'dev1');
  } finally { p.done(); }
});

// ---- release and agent stop ------------------------------------------------------------------------------
test('pool release records the copy\'s HEAD', () => {
  const p = project();
  try {
    p.start('dev1'); assert.equal(p.got(p.claim('dev1')), 'wc-a');
    assert.equal(p.team('pool', 'release', 'wc-a', '--holder', 'dev1').status, 0);
    const rec = p.state().copies?.['wc-a']?.head || '';
    assert.ok(rec.length >= 7 && p.head('wc-a').startsWith(rec), `recorded head "${rec}" = ${p.head('wc-a')}`);
  } finally { p.done(); }
});

test('agent stop frees the agent\'s safe copies (HEAD recorded) and keeps a copy with work in it', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'] });
  try {
    p.start('dev1'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    const s1 = p.team('agent', 'stop', 'dev1', '--tokens', '1000'); assert.equal(s1.status, 0, s1.out);
    assert.equal(p.state().claims['wc-a'], undefined, 'clean copy freed at agent stop');
    const rec = p.state().copies?.['wc-a']?.head || '';
    assert.ok(rec.length >= 7 && p.head('wc-a').startsWith(rec), 'HEAD recorded');
    assert.match(p.listLine('wc-a'), /^wc-a: free/);

    p.start('dev2'); assert.equal(p.got(p.claim('dev2', 'T-002')), 'wc-a');
    p.write(p.wc['wc-a'], { 'Cargo.toml': 'paused work\n' });
    const s2 = p.team('agent', 'stop', 'dev2', '--tokens', '1000'); assert.equal(s2.status, 0, s2.out);
    assert.equal(p.state().claims['wc-a']?.holder, 'dev2', 'a copy with work in it keeps its claim');
    assert.match(s2.out, /wc-a/, 'and the stop says so');
    p.start('dev3'); assert.equal(p.got(p.claim('dev3', 'T-003')), 'wc-b', 'paused work is never handed out');
  } finally { p.done(); }
});

// ---- hand-off and landing (C2) ---------------------------------------------------------------------------
test('E-005 replayed: holder moves to task B, task A lands, the next claim never gets the first copy', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'], tasks: [{ id: 'T-001', title: 'a', tier: 2, area: 'kernel', owner: 'dev1', reviewer: 'dev2', status: 'approved' }, { id: 'T-002', title: 'b', tier: 2, area: 'kernel', owner: 'dev1', reviewer: 'dev2' }] });
  try {
    p.start('dev1', '--task', 'T-001'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    gitIn(p.wc['wc-a'], 'checkout', '-q', '-b', 'T-001-a'); p.commit(p.wc['wc-a'], { 'crates/acme-kernel/src/lib.rs': 'a\n' }, '[dev1] T-001: a');
    gitIn(p.wc['wc-a'], 'push', '-q', '-u', 'origin', 'T-001-a');
    assert.equal(p.got(p.claim('dev1', 'T-002')), 'wc-a', 'dev1 now works on T-002 in the same copy');
    gitIn(p.wc['wc-a'], 'checkout', '-q', '-b', 'T-002-b', 'origin/main'); p.write(p.wc['wc-a'], { 'crates/acme-kernel/src/lib.rs': 'b in progress\n' });

    p.start('dev2', '--task', 'T-001'); assert.equal(p.got(p.claim('dev2', 'T-001')), 'wc-b');
    gitIn(p.wc['wc-b'], 'checkout', '-q', '-b', 'T-001-a', 'origin/T-001-a');
    const l = p.team('land', 'T-001', '--wc', 'wc-b', '--by', 'dev2'); assert.equal(l.status, 0, l.out); assert.match(l.out, /LANDED T-001/);
    assert.equal(p.state().claims['wc-a']?.holder, 'dev1', 'land keeps the claim of the copy still in use');
    // D-074 R2 (amends C2): the lander's own safe copy of the landed task is freed; the holder's copy never
    assert.equal(p.state().claims['wc-b'], undefined, 'land frees the copy it ran in (holder = --by, task = landed id, safe)');

    p.start('dev3'); const r = p.claim('dev3', 'T-003'); assert.equal(r.status, 0, r.out);
    assert.equal(p.got(r), 'wc-b', 'the freed lander copy, never the first copy');
  } finally { p.done(); }
});

test('hand-off and land refuse a pool copy claimed by someone else (pool name, path, trailing slash)', () => {
  const p = project({ tasks: [{ id: 'T-001', title: 'a', tier: 2, area: 'kernel', owner: 'dev1', reviewer: 'dev2' }] });
  try {
    p.start('dev1', '--task', 'T-001'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    gitIn(p.wc['wc-a'], 'checkout', '-q', '-b', 'T-001-a'); p.commit(p.wc['wc-a'], { 'crates/acme-kernel/src/lib.rs': 'a\n' }, '[dev1] T-001: a');
    p.start('dev2', '--task', 'T-001');
    const forms = ['wc-a', p.wc['wc-a'], `${p.wc['wc-a']}/`];
    for (const w of forms) {
      const r = p.team('handoff', 'T-001', '--wc', w, '--by', 'dev2');
      assert.notEqual(r.status, 0, `handoff --wc ${w}`); assert.match(r.out, /dev1/, `handoff --wc ${w}: names the holder`);
      assert.doesNotMatch(r.out, /HANDOFF T-001/, `handoff --wc ${w}: no hand-off block`);
    }
    assert.equal(p.status('T-001'), 'in-progress');
    const h = p.team('handoff', 'T-001', '--wc', 'wc-a', '--by', 'dev1'); assert.equal(h.status, 0, h.out);
    assert.equal(p.state().claims['wc-a']?.holder, 'dev1', 'hand-off keeps the claim');

    p.team('note', 'T-001', '--by', 'dev2', '--kind', 'review', 'Result: approved'); assert.equal(p.status('T-001'), 'approved');
    const main0 = gitIn(p.tmp, '--git-dir', path.join(p.tmp, 'remote.git'), 'rev-parse', 'main').stdout.trim();
    for (const w of forms) {
      const r = p.team('land', 'T-001', '--wc', w, '--by', 'dev2');
      assert.notEqual(r.status, 0, `land --wc ${w}`); assert.match(r.out, /dev1/, `land --wc ${w}: names the holder`);
    }
    assert.equal(p.status('T-001'), 'approved');
    assert.equal(gitIn(p.tmp, '--git-dir', path.join(p.tmp, 'remote.git'), 'rev-parse', 'main').stdout.trim(), main0, 'main unchanged');
    assert.equal(p.state().claims['wc-a']?.holder, 'dev1');
  } finally { p.done(); }
});

// ---- repair, doctor, metric -------------------------------------------------------------------------------
test('doctor: a blocked copy with its reason and file count; an agent running in a copy held by another', () => {
  const p = project();
  try {
    p.write(p.wc['wc-b'], { 'a.txt': '1\n', 'b.txt': '2\n' });
    p.start('dev1'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    p.start('dev3', '--wc', 'wc-a');
    const out = p.team('doctor').out.split('\n');
    assert.ok(out.some((l) => /wc-b/.test(l) && /blocked/i.test(l) && /2 files/.test(l)), out.join('\n'));
    assert.ok(out.some((l) => /dev3/.test(l) && /wc-a/.test(l) && /dev1/.test(l)), out.join('\n'));
  } finally { p.done(); }
});

test('pool adopt: coordinator only, gives the copy to the agent working in it; metrics count it as a clash', () => {
  const p = project();
  try {
    p.write(p.wc['wc-a'], { 'Cargo.toml': 'dev3 work\n' });
    p.start('dev3', '--wc', 'wc-a', '--task', 'T-003');
    const bad = p.team('pool', 'adopt', 'wc-a', '--holder', 'dev3', '--task', 'T-003', '--by', 'dev1');
    assert.notEqual(bad.status, 0); assert.equal(p.state().claims?.['wc-a'], undefined);
    const ok = p.team('pool', 'adopt', 'wc-a', '--holder', 'dev3', '--task', 'T-003', '--by', 'coordinator'); assert.equal(ok.status, 0, ok.out);
    assert.deepEqual([p.state().claims['wc-a'].holder, p.state().claims['wc-a'].task], ['dev3', 'T-003']);
    assert.equal(p.got(p.claim('dev3', 'T-003')), 'wc-a', 'the adopted copy is its holder\'s copy');

    const log = fs.readFileSync(path.join(p.tmp, 'state', 'logs', 'claims.jsonl'), 'utf8');
    assert.match(log, /adopt/);
    const md = p.team('metrics', '--days', '1').stdout.split('\n');
    const header = md.find((l) => /pool clashes/i.test(l)); assert.ok(header, 'metrics has a pool clashes column');
    const col = header.split('|').findIndex((x) => /pool clashes/i.test(x));
    const today = md.find((l) => l.startsWith(`| ${new Date().toISOString().slice(0, 10)}`)); assert.ok(today, md.join('\n'));
    assert.equal(today.split('|')[col].trim(), '1');
    assert.match(header, /near miss/i, 'refusals are counted apart');
  } finally { p.done(); }
});

// ---- review B1/B2 (dev1): a hanging git never holds the store past others' wait; --wc forms that name a copy -------
const STORE = await import(path.join(SRC, 'tools', 'lib', 'store.mjs'));
test('hanging git in copies: the claim transaction ends within the store wait, nobody else fails busy or loses a claim', async () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'], hang: true });
  try {
    p.start('dev1'); p.start('dev2');
    for (const c of ['wc-a', 'wc-b']) fs.writeFileSync(path.join(p.wc[c], '.hang'), '');
    const t0 = Date.now(); const c1 = p.teamAsync('pool', 'claim', '--holder', 'dev1', '--task', 'T-001');
    await new Promise((r) => setTimeout(r, 300));
    const other = await p.teamAsync('agent', 'start', 'dev4', '--role', 'developer'); // waits for the mutex
    assert.equal(other.status, 0, `a writer waiting on the claim's transaction did not get the store: ${other.out}`);
    const r1 = await c1; const ms = Date.now() - t0;
    assert.equal(r1.status, 0, r1.out); assert.equal(p.got({ stdout: r1.out }), 'wc-c');
    assert.match(r1.out, /skipped wc-a: blocked: git error or timeout/);
    assert.ok(ms < STORE.MUTEX_WAIT_MS, `claim took ${ms} ms`);
    const r2 = p.claim('dev2', 'T-002'); assert.equal(r2.status, 3, r2.out); // wc-a, wc-b fail closed; wc-c is dev1's
    const s = p.state(); assert.equal(s.claims['wc-c']?.holder, 'dev1'); assert.equal(s.agents.dev1.wc, 'wc-c');
    assert.ok(s.agents.dev4, 'the concurrent agent start was kept');
  } finally { p.done(); }
});

test('hanging git in every copy but the last: the transaction stops at its git budget and fails closed', async () => {
  const copies = ['wc-a', 'wc-b', 'wc-c', 'wc-d', 'wc-e', 'wc-f'];
  const p = project({ copies, hang: true });
  try {
    p.start('dev1');
    for (const c of copies.slice(0, -1)) fs.writeFileSync(path.join(p.wc[c], '.hang'), '');
    const t0 = Date.now(); const c1 = p.teamAsync('pool', 'claim', '--holder', 'dev1', '--task', 'T-001');
    await new Promise((r) => setTimeout(r, 300));
    const other = await p.teamAsync('agent', 'start', 'dev4', '--role', 'developer');
    assert.equal(other.status, 0, `store busy for another writer: ${other.out}`);
    const r1 = await c1; const ms = Date.now() - t0;
    assert.ok(ms < STORE.MUTEX_WAIT_MS, `claim held the store ${ms} ms (wait limit ${STORE.MUTEX_WAIT_MS}, stale ${STORE.STALE_MS})`);
    assert.equal(r1.status, 3, r1.out); // the last copy is never checked once the budget is spent: blocked, not handed out
    assert.match(r1.out, /wc-f: blocked: git error or timeout/);
    assert.equal(p.state().claims['wc-f'], undefined);
  } finally { p.done(); }
});

test('the transaction git budget stays well inside the store wait and the stale rule', () => {
  const src = fs.readFileSync(path.join(SRC, 'tools', 'team.mjs'), 'utf8');
  assert.match(src, /const TXN_GIT_BUDGET_MS = Math\.floor\(store\.MUTEX_WAIT_MS \/ 2\);/, 'budget derived from the store wait');
  assert.match(src, /const TXN_GIT_CALL_MS = 2_000;/);
  assert.ok(STORE.MUTEX_WAIT_MS / 2 + 2_000 < STORE.STALE_MS, 'a budget plus one overrunning call stays under the stale rule');
});

test('hand-off and land refuse a held copy named by a subfolder, its .git, a symlink or a symlinked parent', () => {
  const p = project({ tasks: [{ id: 'T-001', title: 'a', tier: 2, area: 'kernel', owner: 'dev1', reviewer: 'dev2' }] });
  try {
    p.start('dev1', '--task', 'T-001'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    gitIn(p.wc['wc-a'], 'checkout', '-q', '-b', 'T-001-a'); p.commit(p.wc['wc-a'], { 'crates/acme-kernel/src/lib.rs': 'a\n' }, '[dev1] T-001: a');
    p.start('dev2', '--task', 'T-001');
    fs.symlinkSync(p.wc['wc-a'], path.join(p.tmp, 'link-a')); fs.symlinkSync(path.join(p.tmp, 'pool'), path.join(p.tmp, 'link-pool'));
    const forms = [path.join(p.wc['wc-a'], 'crates'), 'pool/wc-a/crates', path.join(p.wc['wc-a'], 'crates', 'acme-kernel', 'src'),
      path.join(p.wc['wc-a'], '.git'), path.join(p.tmp, 'link-a'), path.join(p.tmp, 'link-a', 'crates'), path.join(p.tmp, 'link-pool', 'wc-a')];
    for (const w of forms) {
      const r = p.team('handoff', 'T-001', '--wc', w, '--by', 'dev2');
      assert.notEqual(r.status, 0, `handoff --wc ${w}`); assert.match(r.out, /wc-a is claimed by dev1/, `handoff --wc ${w}: ${r.out}`);
    }
    assert.equal(gitIn(p.tmp, '--git-dir', path.join(p.tmp, 'remote.git'), 'branch', '--list', 'T-001-a').stdout.trim(), '', 'nothing pushed');
    assert.equal(p.status('T-001'), 'in-progress');
    // the holder hands off from a subfolder: the work runs at the copy's top level
    const h = p.team('handoff', 'T-001', '--wc', path.join(p.wc['wc-a'], 'crates'), '--by', 'dev1'); assert.equal(h.status, 0, h.out);
    assert.match(h.out, /branch: T-001-a/);
    p.team('note', 'T-001', '--by', 'dev2', '--kind', 'review', 'Result: approved'); assert.equal(p.status('T-001'), 'approved');
    const main0 = gitIn(p.tmp, '--git-dir', path.join(p.tmp, 'remote.git'), 'rev-parse', 'main').stdout.trim();
    for (const w of forms) {
      const r = p.team('land', 'T-001', '--wc', w, '--by', 'dev2');
      assert.notEqual(r.status, 0, `land --wc ${w}`); assert.match(r.out, /wc-a is claimed by dev1/, `land --wc ${w}: ${r.out}`);
    }
    assert.equal(gitIn(p.tmp, '--git-dir', path.join(p.tmp, 'remote.git'), 'rev-parse', 'main').stdout.trim(), main0, 'main unchanged');
    assert.equal(p.status('T-001'), 'approved');
  } finally { p.done(); }
});

test('an agent working in a subfolder or through a symlink holds that copy (no claim hands it out)', () => {
  const p = project();
  try {
    fs.symlinkSync(p.wc['wc-a'], path.join(p.tmp, 'link-a'));
    p.start('dev9', '--wc', path.join(p.tmp, 'link-a', 'crates'));
    assert.match(p.listLine('wc-a'), /dev9/);
    p.start('dev1'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-b');
  } finally { p.done(); }
});

// ---- D-074 R2 (T-271, amends D-041; C2 stays dead: never "every claim of the landed task") ---------------------
// Written before the code (test writer, D-074): the builder fixes the wording, these tests fix the behaviour.
// Printed lines: a copy kept after land or agent stop is named on a line with "kept <wc>" and the reason.
const TOOL = (p) => path.join(p.tmp, 'tools', 'team.mjs');
const setGate = (p, cmd) => { const f = path.join(p.tmp, 'config', 'team.json'); const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.commands.gate = cmd; fs.writeFileSync(f, JSON.stringify(c)); };
const claimRows = (p) => { const f = path.join(p.tmp, 'state', 'logs', 'claims.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
const remoteMain = (p) => gitIn(p.tmp, '--git-dir', path.join(p.tmp, 'remote.git'), 'rev-parse', 'main').stdout.trim();
const keptLine = (out, wc) => out.split('\n').find((l) => new RegExp(`\\bkept ${wc}\\b`).test(l)) || '';

// dev1 builds T-001 in wc-a (pushed, approved); dev2 reviews it in the copy it claims for `reviewTask`.
function approvedT001(p, reviewTask = 'T-001') {
  p.start('dev1', '--task', 'T-001'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
  gitIn(p.wc['wc-a'], 'checkout', '-q', '-b', 'T-001-a'); p.commit(p.wc['wc-a'], { 'crates/acme-kernel/src/lib.rs': 'a\n' }, '[dev1] T-001: a');
  gitIn(p.wc['wc-a'], 'push', '-q', '-u', 'origin', 'T-001-a');
  p.start('dev2', '--task', reviewTask); assert.equal(p.got(p.claim('dev2', reviewTask)), 'wc-b');
  gitIn(p.wc['wc-b'], 'fetch', '-q', 'origin'); gitIn(p.wc['wc-b'], 'checkout', '-q', '-b', 'T-001-a', 'origin/T-001-a');
}
const T001 = [{ id: 'T-001', title: 'a', tier: 2, area: 'kernel', owner: 'dev1', reviewer: 'dev2', status: 'approved' }];

test('R2 land: frees exactly the copy it ran in, through releaseCopy (HEAD recorded) and the claim log', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c', 'wc-d'], tasks: T001 });
  try {
    approvedT001(p);
    // dev2 also holds wc-c for the same task: land frees only the copy it ran in, not every claim of the task
    p.editState((s) => { s.claims['wc-c'] = { holder: 'dev2', task: 'T-001', since: Date.now(), expiresAt: Date.now() + DAY }; });
    const l = p.team('land', 'T-001', '--wc', 'wc-b', '--by', 'dev2'); assert.equal(l.status, 0, l.out); assert.match(l.out, /LANDED T-001/);
    const s = p.state();
    assert.equal(s.claims['wc-b'], undefined, 'the lander\'s copy is freed');
    assert.equal(s.claims['wc-c']?.holder, 'dev2', 'another copy of the same holder and task is not freed');
    assert.equal(s.claims['wc-a']?.holder, 'dev1', 'the author\'s copy is not freed');
    assert.equal(path.basename(String(s.agents.dev2?.wc || '')), '', 'the lander no longer works in the freed copy');
    const rec = s.copies?.['wc-b']?.head || '';
    assert.ok(rec.length >= 7 && remoteMain(p).startsWith(rec), `recorded head "${rec}" = main ${remoteMain(p)}`);
    const rows = claimRows(p).filter((x) => x.type === 'release' && x.wc === 'wc-b');
    assert.equal(rows.length, 1, JSON.stringify(rows)); assert.equal(rows[0].by, 'land'); assert.equal(rows[0].holder, 'dev2');
    assert.ok(!claimRows(p).some((x) => x.type === 'release' && x.wc !== 'wc-b'), 'one release row only');
    assert.match(l.out, /wc-b/, 'land says which copy it freed');
    assert.match(p.listLine('wc-b'), /^wc-b: free/);
  } finally { p.done(); }
});

test('R2 land: the claim names another task → copy kept, LANDED stands, the reason printed', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'], tasks: T001 });
  try {
    approvedT001(p, 'T-005');
    const l = p.team('land', 'T-001', '--wc', 'wc-b', '--by', 'dev2'); assert.equal(l.status, 0, l.out); assert.match(l.out, /LANDED T-001/);
    assert.deepEqual([p.state().claims['wc-b']?.holder, p.state().claims['wc-b']?.task], ['dev2', 'T-005']);
    assert.match(keptLine(l.out, 'wc-b'), /T-005/, `kept line names the claim's task: ${l.out}`);
    assert.ok(!claimRows(p).some((x) => x.type === 'release'), 'no release row');
    assert.equal(p.status('T-001'), 'merged');
  } finally { p.done(); }
});

test('R2 land: the tree is not safe after the push (gate left a file) → copy kept, LANDED stands, the reason printed', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'], tasks: T001 });
  try {
    approvedT001(p); setGate(p, 'touch gate-out.txt');
    const l = p.team('land', 'T-001', '--wc', 'wc-b', '--by', 'dev2'); assert.equal(l.status, 0, l.out); assert.match(l.out, /LANDED T-001/);
    assert.equal(p.state().claims['wc-b']?.holder, 'dev2', 'work in the copy keeps its claim');
    assert.match(keptLine(l.out, 'wc-b'), /changed or untracked/, `kept line gives the tree reason: ${l.out}`);
    assert.ok(!claimRows(p).some((x) => x.type === 'release'), 'no release row');
    assert.equal(p.status('T-001'), 'merged');
  } finally { p.done(); }
});

test('R2 land: the claim changed hands during the gate (holder ≠ --by) → copy kept for the new holder', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'], tasks: T001 });
  try {
    approvedT001(p); p.start('dev3', '--task', 'T-001');
    // same task, safe tree: only the holder check keeps dev3's copy
    setGate(p, `"${process.execPath}" "${TOOL(p)}" pool adopt wc-b --holder dev3 --task T-001 --by coordinator`);
    const l = p.team('land', 'T-001', '--wc', 'wc-b', '--by', 'dev2'); assert.equal(l.status, 0, l.out); assert.match(l.out, /LANDED T-001/);
    assert.equal(p.state().claims['wc-b']?.holder, 'dev3', `the new holder keeps it: ${l.out}`);
    assert.match(keptLine(l.out, 'wc-b'), /dev3/, `kept line names the holder: ${l.out}`);
    assert.ok(!claimRows(p).some((x) => x.type === 'release'), 'no release row');
  } finally { p.done(); }
});

test('R2 land: an unclaimed copy (agent working in it) → nothing released, no release row', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'], tasks: T001 });
  try {
    approvedT001(p);
    assert.equal(p.team('pool', 'release', 'wc-b', '--holder', 'dev2').status, 0);
    p.editState((s) => { s.agents.dev2.wc = 'wc-b'; }); // still working there, no claim
    const l = p.team('land', 'T-001', '--wc', 'wc-b', '--by', 'dev2'); assert.equal(l.status, 0, l.out);
    assert.ok(!claimRows(p).some((x) => x.type === 'release' && x.by === 'land'), 'land releases no claim it does not see');
    assert.equal(p.state().claims['wc-a']?.holder, 'dev1');
  } finally { p.done(); }
});

test('R2 claim: another task while its own copy has work waiting → a free copy, both claims kept and printed', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'] });
  try {
    p.start('dev1', '--task', 'T-001'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    gitIn(p.wc['wc-a'], 'checkout', '-q', '-b', 'T-001-a'); p.commit(p.wc['wc-a'], { 'Cargo.toml': 'unpushed\n' }, 'wip'); // work waiting
    const r = p.claim('dev1', 'T-002'); assert.equal(r.status, 0, r.out);
    assert.equal(p.got(r), 'wc-b', `a free copy: ${r.out}`);
    const s = p.state();
    assert.deepEqual([s.claims['wc-a']?.holder, s.claims['wc-a']?.task], ['dev1', 'T-001'], 'the copy with work keeps its claim and task');
    assert.deepEqual([s.claims['wc-b']?.holder, s.claims['wc-b']?.task], ['dev1', 'T-002']);
    assert.equal(path.basename(String(s.agents.dev1.wc)), 'wc-b', 'the agent works in the new copy');
    assert.match(r.out, /wc-a[^\n]*T-001/, `both claims printed: ${r.out}`); assert.match(r.out, /wc-b[^\n]*T-002|wc=.*wc-b/, r.out);
    assert.ok(claimRows(p).some((x) => x.type === 'claim' && x.wc === 'wc-b' && x.task === 'T-002'));
    // resuming T-002 stays in wc-b; returning to T-001 goes back to the copy holding its work
    assert.equal(p.got(p.claim('dev1', 'T-002')), 'wc-b');
    const back = p.claim('dev1', 'T-001'); assert.equal(back.status, 0, back.out);
    assert.equal(p.got(back), 'wc-a', `back to the copy with the T-001 work: ${back.out}`);
    assert.equal(p.state().claims['wc-b']?.task, 'T-002', 'the other claim is not re-tagged');
    assert.equal(Object.keys(p.state().claims).length, 2, 'no third copy');
  } finally { p.done(); }
});

test('R2 claim: own copy dirty (uncommitted) → a free copy; untouched dirty copy keeps its claim', () => {
  const p = project();
  try {
    p.start('dev1', '--task', 'T-001'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    p.write(p.wc['wc-a'], { 'Cargo.toml': 'my own work\n' });
    const r = p.claim('dev1', 'T-002'); assert.equal(r.status, 0, r.out);
    assert.equal(p.got(r), 'wc-b', r.out);
    assert.equal(p.state().claims['wc-a']?.task, 'T-001');
    assert.equal(fs.readFileSync(path.join(p.wc['wc-a'], 'Cargo.toml'), 'utf8'), 'my own work\n', 'the work is untouched');
  } finally { p.done(); }
});

test('R2 claim: own copy not safe and no free copy → exit 3, nothing changes', () => {
  const p = project();
  try {
    p.start('dev1', '--task', 'T-001'); assert.equal(p.got(p.claim('dev1', 'T-001')), 'wc-a');
    p.write(p.wc['wc-a'], { 'Cargo.toml': 'my own work\n' });
    p.start('dev2'); assert.equal(p.got(p.claim('dev2', 'T-009')), 'wc-b');
    const before = JSON.stringify(p.state().claims);
    const r = p.claim('dev1', 'T-002'); assert.equal(r.status, 3, r.out);
    assert.equal(JSON.stringify(p.state().claims), before, 'no claim re-tagged or added');
    assert.equal(path.basename(String(p.state().agents.dev1.wc)), 'wc-a');
  } finally { p.done(); }
});

test('R2 agent stop: a safe copy pending landing (task in-review/approved, holder = its reviewer) is kept until the claim TTL', () => {
  const tasks = [
    { id: 'T-001', title: 'a', owner: 'dev1', reviewer: 'dev2', status: 'approved' },
    { id: 'T-002', title: 'b', owner: 'dev1', reviewer: 'dev2', status: 'in-review' },
    { id: 'T-003', title: 'c', owner: 'dev1', reviewer: 'dev2', status: 'in-progress' },
    { id: 'T-004', title: 'd', owner: 'dev1', reviewer: 'dev9', status: 'approved' },
    { id: 'T-005', title: 'e', owner: 'dev1', reviewer: 'dev2', status: 'approved' },
  ];
  const copies = ['wc-a', 'wc-b', 'wc-c', 'wc-d', 'wc-e', 'wc-f'];
  const p = project({ copies, tasks });
  try {
    p.start('dev2');
    p.editState((s) => {
      const c = (task, ttl = DAY) => ({ holder: 'dev2', task, since: Date.now() - 60_000, expiresAt: Date.now() + ttl });
      Object.assign(s.claims, { 'wc-a': c('T-001'), 'wc-b': c('T-002'), 'wc-c': c('T-003'), 'wc-d': c('T-004'), 'wc-e': c('T-005', -60_000) });
    });
    const r = p.team('agent', 'stop', 'dev2', '--tokens', '1000'); assert.equal(r.status, 0, r.out);
    const s = p.state();
    assert.equal(s.claims['wc-a']?.holder, 'dev2', 'approved, dev2 reviews: landing pending, kept');
    assert.equal(s.claims['wc-b']?.holder, 'dev2', 'in-review, dev2 reviews: kept');
    assert.equal(s.claims['wc-c'], undefined, 'in-progress: freed');
    assert.equal(s.claims['wc-d'], undefined, 'approved but another reviewer: freed');
    assert.equal(s.claims['wc-e'], undefined, 'past the claim TTL: freed');
    assert.ok(keptLine(r.out, 'wc-a') && keptLine(r.out, 'wc-b'), `kept copies printed: ${r.out}`);
    assert.match(r.out, /freed wc-c/); assert.match(r.out, /freed wc-d/); assert.match(r.out, /freed wc-e/);
    // a kept copy is not handed out; its holder gets it back after a restart
    p.start('dev7'); assert.equal(p.got(p.claim('dev7', 'T-010')), 'wc-c');
    p.start('dev2', '--task', 'T-001'); assert.equal(p.got(p.claim('dev2', 'T-001')), 'wc-a');
  } finally { p.done(); }
});

// ---- T-272 (T-271 review minors; test writer, D-074): the pending-landing copy after its TTL, a restarted reviewer
// claiming another task, the pending mark on re-claim, and land's exit when logging the release fails.
// dev2 reviews T-001 (approved) in wc-a and stops: wc-a is kept, landing pending.
function pendingWcA(p) {
  p.start('dev2', '--task', 'T-001'); assert.equal(p.got(p.claim('dev2', 'T-001')), 'wc-a');
  const r = p.team('agent', 'stop', 'dev2', '--tokens', '1000'); assert.equal(r.status, 0, r.out);
  assert.ok(keptLine(r.out, 'wc-a'), `kept: ${r.out}`); assert.equal(p.state().claims['wc-a']?.pending, 'landing');
}
const REVIEWED = [{ id: 'T-001', title: 'a', owner: 'dev1', reviewer: 'dev2', status: 'approved' }];

test('T-272 pending landing: inside the TTL the copy is held; past the TTL it is listed free and handed out', () => {
  const p = project({ tasks: REVIEWED });
  try {
    pendingWcA(p);
    assert.match(p.listLine('wc-a'), /landing pending/, p.listLine('wc-a'));
    p.start('dev7'); assert.equal(p.got(p.claim('dev7', 'T-010')), 'wc-b', 'inside the TTL: another copy');
    assert.equal(p.team('pool', 'release', '--holder', 'dev7').status, 0);
    p.editState((s) => { s.claims['wc-a'].expiresAt = Date.now() - 60_000; });
    assert.doesNotMatch(p.listLine('wc-a'), /landing pending/, p.listLine('wc-a'));
    assert.match(p.listLine('wc-a'), /^wc-a: free/, p.listLine('wc-a'));
    const r = p.claim('dev7', 'T-010'); assert.equal(r.status, 0, r.out); assert.equal(p.got(r), 'wc-a', 'past the TTL: handed out');
  } finally { p.done(); }
});

test('T-272 pending landing: the restarted reviewer claiming another task gets a free copy; the pending copy keeps T-001', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'], tasks: [...REVIEWED, { id: 'T-009', title: 'b', owner: 'dev2', reviewer: 'dev3' }] });
  try {
    pendingWcA(p);
    p.start('dev2', '--task', 'T-009');
    const r = p.claim('dev2', 'T-009'); assert.equal(r.status, 0, r.out);
    assert.equal(p.got(r), 'wc-b', `not the copy waiting for the landing: ${r.out}`);
    assert.deepEqual([p.state().claims['wc-a']?.holder, p.state().claims['wc-a']?.task], ['dev2', 'T-001'], 'the pending copy keeps its task');
    assert.equal(p.state().claims['wc-b']?.task, 'T-009');
    // and the landing finds its copy: back to T-001 → wc-a
    const back = p.claim('dev2', 'T-001'); assert.equal(back.status, 0, back.out); assert.equal(p.got(back), 'wc-a');
  } finally { p.done(); }
});

test('T-272 pending landing: re-claiming the task clears the pending mark', () => {
  const p = project({ tasks: REVIEWED });
  try {
    pendingWcA(p);
    p.start('dev2', '--task', 'T-001');
    const r = p.claim('dev2', 'T-001'); assert.equal(r.status, 0, r.out); assert.equal(p.got(r), 'wc-a');
    assert.equal(p.state().claims['wc-a']?.pending, undefined, 'no pending mark on a claim its holder works in again');
  } finally { p.done(); }
});

test('T-272 land: logging the release after LANDED fails → exit 0, LANDED stands (never fail a landed task)', () => {
  const p = project({ copies: ['wc-a', 'wc-b', 'wc-c'], tasks: T001 });
  try {
    approvedT001(p);
    const f = path.join(p.tmp, 'state', 'logs', 'claims.jsonl'); fs.rmSync(f, { force: true }); fs.mkdirSync(f); // appends to it now throw
    const l = p.team('land', 'T-001', '--wc', 'wc-b', '--by', 'dev2');
    assert.match(l.out, /LANDED T-001/, l.out);
    assert.equal(l.status, 0, `a landed task never exits non-zero: ${l.out}`);
    assert.equal(p.status('T-001'), 'merged');
  } finally { p.done(); }
});

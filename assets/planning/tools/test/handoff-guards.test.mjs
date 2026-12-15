// T-393 (D-098 items 3 and 4 at the CLI): a gate check lands with its self-test; no hand-off over live processes.
// Written before the build by the test writer (D-017 A4, D-085), from D-098's decision and test strategy and the CLI
// surface only (`handoff`, `land`). Real temp git repos and the real store, as area-queue.test.mjs; no fake git.
// Rulings assumed here (builder: CHECKPOINT if contested):
//   G1 The item 3 refusal names "self-test" and exits non-zero; nothing pushed, no HANDOFF block, no check run, the
//      row keeps its status; at land: main unchanged.
//   G2 (superseded by D-098 A1, T-422) the way out is the coordinator's row field, not a flag: gate-na-field.test.mjs.
//   G3 Item 4: the refusal prints each live process's pid and the start of its command; a refused hand-off leaves
//      no trace (as G1). The tool's own process and its ancestors (a shell in the copy, an argument naming the copy)
//      never count. With no /proc (env TEAM_TEST_PROC_ROOT=<missing dir>, the seam of disk-space.test.mjs U3) the
//      hand-off prints "not checked" and passes.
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

function project(tasks = []) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't393h-')));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), tasks.map((t) => JSON.stringify({ tier: 2, path: 'light', kind: 'product', status: 'in-progress', ...t })).join('\n') + '\n');
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', heavySlots: 2, pool: { ...cfg.pool, dir: 'pool', copies: ['wcx'] },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] } });
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  gitIn(seed, 'init', '-q', '-b', 'main');
  const seedFiles = { 'scripts/check.sh': '#!/bin/sh\n# gate\nexit 0\n', 'scripts/test-check.sh': '#!/bin/sh\n# self-test\nexit 0\n', 'docs/readme.md': 'base\n', '.gitignore': 'target/\n' };
  for (const [f, c] of Object.entries(seedFiles)) { fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true }); fs.writeFileSync(path.join(seed, f), c); }
  gitIn(seed, 'add', ...Object.keys(seedFiles)); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wc = path.join(tmp, 'pool', 'wcx'); gitIn(tmp, 'clone', '-q', 'remote.git', wc); for (const [k, v] of Object.entries(ID)) gitIn(wc, 'config', k, v);
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100' };
  delete env.TEAM_TEST_DISK_PCT; delete env.TEAM_TEST_PROC_ROOT;
  const tool = path.join(tmp, 'tools', 'team.mjs');
  const teamEnv = (extra, ...a) => { const r = spawnSync(process.execPath, [tool, ...a], { cwd: tmp, encoding: 'utf8', env: { ...env, ...extra }, timeout: 90_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const team = (...a) => teamEnv({}, ...a);
  const status = (id) => /\[([a-z-]+)\]/.exec(team('task', 'show', id).stdout)?.[1];
  const note = (id) => { const f = path.join(tmp, 'tracking', 'notes', `${id}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  const remoteHas = (branch) => gitIn(tmp, '--git-dir', 'remote.git', 'rev-parse', '--verify', '-q', `refs/heads/${branch}`).status === 0;
  const mainSha = () => gitIn(tmp, '--git-dir', 'remote.git', 'rev-parse', 'refs/heads/main').stdout.trim();
  const runs = (id) => { const f = path.join(tmp, 'state', 'logs', 'runs.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.task === id) : []; };
  // a branch of the task from origin/main with one commit changing `files`
  const work = (id, files, push = false) => {
    gitIn(wc, 'fetch', '-q', 'origin'); gitIn(wc, 'checkout', '-q', '-b', `${id}-x`, 'origin/main');
    for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(wc, f)), { recursive: true }); fs.writeFileSync(path.join(wc, f), c); }
    gitIn(wc, 'add', ...Object.keys(files)); gitIn(wc, 'commit', '-q', '-m', `[dev1] ${id}: work`);
    if (push) assert.equal(gitIn(wc, 'push', '-q', '-u', 'origin', `HEAD:refs/heads/${id}-x`).status, 0);
  };
  const kids = [];
  const live = (sub = '') => { const d = path.join(wc, sub); fs.mkdirSync(d, { recursive: true }); const k = spawn('sleep', ['120'], { cwd: d, stdio: 'ignore' }); kids.push(k); return k; };
  const done = () => { kids.forEach((k) => { try { k.kill('SIGKILL'); } catch { /* gone */ } }); fs.rmSync(tmp, { recursive: true, force: true }); };
  return { tmp, wc, env, tool, team, teamEnv, status, note, remoteHas, mainSha, runs, work, live, done };
}
const row = (id, st, extra = {}) => ({ id, title: id, area: 'platform', owner: 'dev1', reviewer: 'dev2', status: st, ...extra });
const noTrace = (p, id, before) => {
  assert.equal(p.status(id), before, `${id} keeps its status`);
  assert.equal(p.remoteHas(`${id}-x`), false, 'no push of the branch');
  assert.doesNotMatch(p.note(id), /HANDOFF/, 'no HANDOFF block');
  assert.deepEqual(p.runs(id), [], 'no check run');
};
const CHECK = { 'scripts/check.sh': '#!/bin/sh\n# gate, a new check\ngrep -q x y && exit 1\nexit 0\n' };
const SELF = { 'scripts/test-check.sh': '#!/bin/sh\n# self-test: one fixture passes, one fails\nexit 0\n' };
const OTHER = { 'docs/readme.md': 'changed\n' };
const sleepGone = (k) => new Promise((r) => { if (k.exitCode !== null || k.signalCode) r(); else { k.once('exit', r); k.kill('SIGKILL'); } });

// ================================================================ item 3: a gate check lands with its self-test

const COMBOS = [
  { name: 'neither script changed', files: OTHER, refused: false },
  { name: 'only test-check.sh changed', files: SELF, refused: false },
  { name: 'check.sh and test-check.sh changed', files: { ...CHECK, ...SELF }, refused: false },
  { name: 'only check.sh changed', files: { ...CHECK, ...OTHER }, refused: true },
];
for (const c of COMBOS) {
  test(`hand-off, ${c.name} → ${c.refused ? 'refused (self-test)' : 'passes'}`, () => {
    const p = project([row('T-001', 'in-progress')]);
    try {
      p.work('T-001', c.files);
      const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
      if (c.refused) { assert.notEqual(r.status, 0, r.out); assert.match(r.out, /self-test/i, r.out); noTrace(p, 'T-001', 'in-progress'); }
      else { assert.equal(r.status, 0, r.out); assert.equal(p.status('T-001'), 'in-review'); }
    } finally { p.done(); }
  });
}

test('hand-off: a check.sh change in a later commit of the branch is still seen (the branch diff, not the last commit)', () => {
  const p = project([row('T-001', 'in-progress')]);
  try {
    p.work('T-001', CHECK); fs.writeFileSync(path.join(p.wc, 'docs', 'readme.md'), 'later\n'); gitIn(p.wc, 'add', 'docs/readme.md'); gitIn(p.wc, 'commit', '-q', '-m', '[dev1] T-001: later');
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /self-test/i);
  } finally { p.done(); }
});

test('land: only check.sh changed → refused (self-test), main unchanged; with its self-test → lands', () => {
  const p = project([row('T-001', 'approved')]);
  try {
    p.work('T-001', CHECK, true); const before = p.mainSha();
    const r = p.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2');
    assert.notEqual(r.status, 0, r.out); assert.match(r.out, /self-test/i, r.out);
    assert.equal(p.mainSha(), before, 'main unchanged');
  } finally { p.done(); }
  const q = project([row('T-001', 'approved')]);
  try {
    q.work('T-001', { ...CHECK, ...SELF }, true); const before = q.mainSha();
    const r = q.team('land', 'T-001', '--wc', 'wcx', '--by', 'dev2'); assert.equal(r.status, 0, r.out);
    assert.notEqual(q.mainSha(), before, 'landed');
  } finally { q.done(); }
});

// ================================================================ item 4: no hand-off over live processes

test('hand-off with a live process in the copy → refused, pid and command printed, no trace; after it exits → passes', async () => {
  const p = project([row('T-001', 'in-progress')]);
  try {
    p.work('T-001', OTHER); const k = p.live('crates/kernel');
    await new Promise((r) => setTimeout(r, 150));
    const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.notEqual(r.status, 0, r.out);
    assert.match(r.out, new RegExp(`\\b${k.pid}\\b`), 'pid printed'); assert.match(r.out, /sleep 120/, 'command printed');
    noTrace(p, 'T-001', 'in-progress');
    await sleepGone(k);
    const ok = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1'); assert.equal(ok.status, 0, ok.out);
    assert.equal(p.status('T-001'), 'in-review');
  } finally { p.done(); }
});

test('hand-off: a long command is cut to its first 80 characters', async () => {
  const p = project([row('T-001', 'in-progress')]);
  try {
    p.work('T-001', OTHER);
    const long = 'x'.repeat(200); const k = spawn('sh', ['-c', `sleep 120; : ${long}`], { cwd: p.wc, stdio: 'ignore' });
    try {
      await new Promise((r) => setTimeout(r, 150));
      const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
      assert.notEqual(r.status, 0, r.out); assert.match(r.out, new RegExp(`\\b${k.pid}\\b`));
      assert.doesNotMatch(r.out, /x{100}/, 'not the whole command');
    } finally { k.kill('SIGKILL'); }
  } finally { p.done(); }
});

test('hand-off from a shell in the copy naming the copy by path: the tool and its ancestors do not count', () => {
  const p = project([row('T-001', 'in-progress')]);
  try {
    p.work('T-001', OTHER);
    // sh (cwd in the copy) → node team.mjs handoff --wc <copy path> (cwd in the copy, argument = the copy)
    const cmd = `cd '${p.wc}' && '${process.execPath}' '${p.tool}' handoff T-001 --wc '${p.wc}' --by dev1; echo "exit=$?"`;
    const r = spawnSync('sh', ['-c', cmd], { cwd: p.wc, encoding: 'utf8', env: p.env, timeout: 90_000 });
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /exit=0/, out); assert.equal(p.status('T-001'), 'in-review');
  } finally { p.done(); }
});

test('hand-off with no /proc: prints "not checked" and passes', () => {
  const p = project([row('T-001', 'in-progress')]);
  try {
    p.work('T-001', OTHER); p.live('crates');
    const r = p.teamEnv({ TEAM_TEST_PROC_ROOT: path.join(p.tmp, 'no-proc-here') }, 'handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1');
    assert.equal(r.status, 0, r.out); assert.match(r.out, /not checked/i);
    assert.equal(r.out.match(/not checked/gi).length, 1, 'once');
  } finally { p.done(); }
});

test('hand-off: a process in another copy of the pool does not block this one', () => {
  const p = project([row('T-001', 'in-progress')]);
  try {
    p.work('T-001', OTHER);
    const sib = path.join(p.tmp, 'pool', 'wcx2'); fs.mkdirSync(sib, { recursive: true });
    const k = spawn('sleep', ['120'], { cwd: sib, stdio: 'ignore' });
    try { const r = p.team('handoff', 'T-001', '--wc', 'wcx', '--by', 'dev1'); assert.equal(r.status, 0, r.out); } finally { k.kill('SIGKILL'); }
  } finally { p.done(); }
});

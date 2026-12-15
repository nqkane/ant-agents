// T-334: `team doctor` must finish and report on a live tree that holds (a) a file or folder whose name is not valid
// UTF-8 (a product test left one under pool/wc-1/target/tmp/...; T-322 PO) and (b) a non-task entry in tracking/notes
// newer than the idle cutoff (.gitkeep in a fresh clone; T-322 QA). Linux file names are bytes: the walk must keep them
// as bytes, or the decoded name (U+FFFD) does not exist and lstat throws ENOENT.
// Run: node --test tools/test/   (no packages, no network)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bigFiles } from '../lib/disk.mjs';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIN = 60_000;
const BAD = Buffer.from([0x61, 0xff, 0xfe, 0x62]); // "a", two bytes that are never UTF-8, "b"
const tmp = (p = 'disk334-') => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
// a path whose last part is BAD, under dir (a string): fs accepts a Buffer path and keeps the bytes as they are
const badIn = (dir) => Buffer.concat([Buffer.from(dir + path.sep), BAD]);

test('bigFiles: a big file with a non-UTF-8 name is found, sized, and the walk does not throw', () => {
  const d = tmp();
  try {
    fs.writeFileSync(badIn(d), Buffer.alloc(2048)); fs.writeFileSync(path.join(d, 'ok.bin'), Buffer.alloc(4096));
    const big = bigFiles(d, 1024);
    assert.equal(big.length, 2, JSON.stringify(big));
    assert.deepEqual(big.map((f) => f.size), [4096, 2048]);
    assert.equal(typeof big[1].file, 'string', 'reported as a string for the message');
    assert.ok(big[1].file.startsWith(d + path.sep), big[1].file);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('bigFiles: the walk enters a folder with a non-UTF-8 name and finds the big file inside', () => {
  const d = tmp();
  try {
    const dir = badIn(d); fs.mkdirSync(dir);
    fs.writeFileSync(Buffer.concat([dir, Buffer.from(path.sep + 'inner.bin')]), Buffer.alloc(2048));
    fs.writeFileSync(Buffer.concat([dir, Buffer.from(path.sep), BAD]), Buffer.alloc(10)); // small, bad name: skipped
    const big = bigFiles(d, 1024);
    assert.equal(big.length, 1, JSON.stringify(big)); assert.equal(big[0].size, 2048);
    assert.ok(big[0].file.endsWith(`${path.sep}inner.bin`), big[0].file);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('bigFiles: the skip list still applies (a skipped folder holding a bad name is not walked)', () => {
  const d = tmp();
  try {
    fs.mkdirSync(path.join(d, 'skip')); fs.writeFileSync(badIn(path.join(d, 'skip')), Buffer.alloc(2048));
    assert.equal(bigFiles(d, 1024, [path.join(d, 'skip')]).length, 0);
    assert.equal(bigFiles(d, 1024).length, 1);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// A throwaway project: tools + config, a task list, the pool and scratch root inside or outside it as asked.
function project({ poolOutside = false } = {}) {
  const root = tmp('t334-');
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(root, d), { recursive: true }); hermeticConfig(root);
  fs.mkdirSync(path.join(root, 'tracking', 'notes'), { recursive: true }); fs.mkdirSync(path.join(root, 'research', 'daily'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tracking', 'tasks.jsonl'), JSON.stringify({ id: 'T-001', title: 'work', area: 'kernel', owner: 'dev1', reviewer: 'dev3', tier: 2, path: 'full', kind: 'product', status: 'in-progress' }) + '\n');
  const outside = poolOutside ? tmp('t334-pool-') : null;
  const poolDir = outside ? path.relative(root, outside) : 'pool'; fs.mkdirSync(path.resolve(root, poolDir), { recursive: true });
  const cfgFile = path.join(root, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', pool: { ...cfg.pool, dir: poolDir, copies: [] }, budgets: { ...cfg.budgets, bigFileMB: 1 },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] }, scratchRoot: `${root}/s/*/scratchpad` });
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const env = { ...process.env, TEAM_STATE_DIR: path.join(root, 'store') };
  const team = (...a) => { const r = spawnSync(process.execPath, [path.join(root, 'tools', 'team.mjs'), ...a], { cwd: root, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const idle = (name, ago) => { const f = path.join(root, 'store', 'state.json'); let s = {}; try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch {}
    s = { rev: 0, fence: 0, claims: {}, agents: {}, ...s }; s.agents[name] = { role: 'developer', task: 'T-001', wc: '', model: 'opus', since: Date.now() - ago };
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(s)); };
  return { root, pool: path.resolve(root, poolDir), team, idle,
    done: () => { fs.rmSync(root, { recursive: true, force: true }); if (outside) fs.rmSync(outside, { recursive: true, force: true }); } };
}
const crashed = (r) => r.status !== 0 || /ENOENT|EISDIR|bad task id|at walk|Error:/.test(r.out);

for (const poolOutside of [false, true]) {
  test(`doctor (pool ${poolOutside ? 'outside' : 'inside'} the planning folder): a non-UTF-8 name deep under a copy's target/tmp → doctor finishes and reports`, () => {
    const p = project({ poolOutside });
    try {
      const deep = path.join(p.pool, 'wc-1', 'target', 'tmp', 'container-f4-raw', 'a.acme'); fs.mkdirSync(deep, { recursive: true });
      fs.writeFileSync(badIn(deep), 'x');                                                     // the live case: a small file
      const bigDir = badIn(path.join(p.pool, 'wc-1', 'target', 'tmp')); fs.mkdirSync(bigDir);  // and a big one inside a bad folder
      fs.writeFileSync(Buffer.concat([bigDir, Buffer.from(path.sep + 'big.bin')]), Buffer.alloc(2 * 1048576));
      const r = p.team('doctor');
      assert.ok(!crashed(r), r.out);
      assert.ok(r.out.split('\n').some((l) => l.startsWith('! ') && /2 MB .*big\.bin > 1 MB/.test(l)), `big file reported: ${r.out}`);
    } finally { p.done(); }
  });
}

// Non-task entries in tracking/notes newer than the idle cutoff, with an idle agent so doctor reads the notes.
const STRAYS = [
  ['.gitkeep (empty file)', (d) => fs.writeFileSync(path.join(d, '.gitkeep'), '')],
  ['README.md', (d) => fs.writeFileSync(path.join(d, 'README.md'), '# notes\n')],
  ['T-001.md.orig (left by a merge)', (d) => fs.writeFileSync(path.join(d, 'T-001.md.orig'), '### 2026-12-08 10:00 · dev1 · CHECKPOINT\nx\n')],
  ['a sub-folder', (d) => fs.mkdirSync(path.join(d, 'old'))],
  ['a non-UTF-8 name', (d) => fs.writeFileSync(badIn(d), 'x')],
];
for (const [what, make] of STRAYS) {
  test(`doctor: ${what} in tracking/notes, newer than the idle cutoff → doctor finishes and still reports the idle run`, () => {
    const p = project();
    try {
      p.idle('dev1', 2 * 60 * MIN); make(path.join(p.root, 'tracking', 'notes'));
      const r = p.team('doctor');
      assert.ok(!crashed(r), r.out);
      assert.equal(r.out.split('\n').filter((l) => l.startsWith('! ') && /\bdev1\b/.test(l) && /no activity/.test(l)).length, 1, r.out);
    } finally { p.done(); }
  });
}

test('doctor: a real note by the agent still counts as activity next to stray entries (the filter keeps T-NNN.md)', () => {
  const p = project();
  try {
    p.idle('dev1', 2 * 60 * MIN); fs.writeFileSync(path.join(p.root, 'tracking', 'notes', '.gitkeep'), '');
    assert.equal(p.team('note', 'T-001', '--by', 'dev1', '--kind', 'checkpoint', 'still working').status, 0);
    const r = p.team('doctor');
    assert.ok(!crashed(r), r.out); assert.doesNotMatch(r.out, /dev1.*no activity/, r.out);
  } finally { p.done(); }
});

// T-225 (D-074 R1): scratch-root allow-list (Bash guard, Write/Edit path hook, doctor), `team tier` on a missing
// base, one entry count for doctor and archive. Written before the build (test writer, D-074), from D-074 and the
// tool surface only. API these tests fix (builder: CHECKPOINT if you depart):
// - config/team.json `scratchRoot`: one glob, `*` = one path segment, ending `/scratchpad` (the only definition).
// - agent names = dev1..dev<developers> + the role keys of `models` (except `developer`).
// - tools/hooks/guard-bash.mjs `check(command, root)` and new tools/hooks/guard-path.mjs `check(filePath, root)`:
//   a reason string = block, null = pass; run as a hook (stdin JSON) they exit 2 on block.
// - no config / no `scratchRoot` = block every path with a `/scratchpad` segment, the reason names the config.
// - `team tier` on a missing base/revision: exit 2, one line naming what is missing, no "tier N" line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { check as guard } from '../hooks/guard-bash.mjs';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ID = { 'user.name': 't', 'user.email': 't@t' };
const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const MODELS = { coordinator: 'opus', 'product-owner': 'opus', 'tech-lead': 'fable', 'security-gate': 'opus', ux: 'opus', qa: 'opus', developer: { 1: 'opus' } };
const PATTERN = '/tmp/claude-*/s/*/scratchpad';
const R = '/tmp/claude-1000/s/226834701713/scratchpad'; // a root the pattern matches

// A config-only root for the hook checks (they read <root>/config/team.json).
function hookRoot(cfg) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 't225h-'));
  if (cfg) { fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'team.json'), JSON.stringify(cfg)); }
  return root;
}
const good = () => hookRoot({ developers: 2, models: MODELS, scratchRoot: PATTERN });
let guardPath = null;
async function pathCheck() {
  if (!guardPath) guardPath = (await import('../hooks/guard-path.mjs')).check; // new file: a missing module fails the test, not the run
  return guardPath;
}

// ---------------------------------------------------------------- scratch root: Bash guard

const ALLOWED = [
  `ls ${R}`, `ls ${R}/`, `ls -la "${R}"`, `mkdir -p ${R}/dev1`, `mkdir -p ${R}/dev2/T-225/tools`,
  `cp -r tools ${R}/dev1/T-225/tools`, `cat "${R}/qa/red.txt"`, `echo x > ${R}/coordinator/n.txt`,
  `rm -rf ${R}/tech-lead/old`, `node --test ${R}/dev1/T-225/tools/test/`, `git diff --no-index tools ${R}/dev1/T-225/tools > ${R}/dev1/p.patch`,
  `ls ${R} && cat ${R}/product-owner/a.md`, `cp a.txt ${R}/security-gate/b.txt`, `mv ${R}/ux/a ${R}/ux/b`,
  'git status', 'ls /tmp', 'cat /tmp/other/scratch/x', `ls ${R.replace('/scratchpad', '')}`,
];
const REFUSED = [
  `echo x > ${R}/x.bak`, `touch ${R}/x.bak`, `cat ${R}/./x`, `cat ${R}//x`, `cat ${R}/dev1/../x`,
  `cat "${R}/x"`, `cat '${R}/x'`, `echo x >${R}/x`, `echo x 2>${R}/err.log`, `echo x >> ${R}/x`, `echo x | tee ${R}/x`,
  `cp a.txt ${R}/x`, `mv a.txt ${R}/x.txt`, `cp -r tools ${R}/tools`, `cp ${R}/dev1/a ${R}/b`, `tool --out=${R}/out.json`,
  `echo x > ${R}/dev2.txt`, `echo x > ${R}/qa-notes.md`, `mkdir ${R}/dev1x`, `mkdir ${R}/dev3`, `mkdir ${R}/Dev1`,
  `mkdir ${R}/developer`, `ls ${R} && echo x > ${R}/m1.diff`, `cd /x && sh ${R}/mut.sh`,
];

test('scratch guard (Bash): own-folder paths and the bare root pass; commands with no scratch path pass', () => {
  const root = good();
  try { for (const c of ALLOWED) assert.equal(guard(c, root), null, `should allow: ${c}`); } finally { fs.rmSync(root, { recursive: true }); }
});

test('scratch guard (Bash): every path under the root needs an agent name as its first segment (hostile variants)', () => {
  const root = good();
  try {
    for (const c of REFUSED) { const why = guard(c, root); assert.ok(why, `should block: ${c}`); assert.match(why, /scratch/i, `says why: ${c}`); }
  } finally { fs.rmSync(root, { recursive: true }); }
});

test('scratch guard (Bash): the names come from the config (developers count, role keys), not a fixed list', () => {
  const root = hookRoot({ developers: 4, models: { ...MODELS, 'release-bot': 'opus' }, scratchRoot: PATTERN });
  try {
    for (const c of [`mkdir ${R}/dev3`, `mkdir ${R}/dev4/x`, `echo x > ${R}/release-bot/a`]) assert.equal(guard(c, root), null, `should allow: ${c}`);
    assert.ok(guard(`mkdir ${R}/dev5`, root), 'dev5 is not configured');
  } finally { fs.rmSync(root, { recursive: true }); }
});

test('scratch guard (Bash): no config or no scratchRoot key = scratch paths blocked with the reason; other commands pass', () => {
  for (const root of [hookRoot(null), hookRoot({ developers: 2, models: MODELS })]) {
    try {
      const why = guard(`cat ${R}/dev1/a`, root); assert.ok(why, 'never pass unknown'); assert.match(why, /config|scratchRoot/i);
      assert.ok(guard(`echo x > /home/u/scratchpad/x`, root), 'any /scratchpad path is blocked while the root is unknown');
      assert.equal(guard('git status', root), null); assert.equal(guard('ls /tmp/x', root), null);
    } finally { fs.rmSync(root, { recursive: true }); }
  }
});

test('scratch guard (Bash): the existing hook blocks a root slip with exit 2 and passes an own-folder write', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't225c-'));
  try {
    fs.cpSync(path.join(SRC, 'tools'), path.join(tmp, 'tools'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'config')); fs.writeFileSync(path.join(tmp, 'config', 'team.json'), JSON.stringify({ developers: 2, models: MODELS, scratchRoot: PATTERN }));
    const hook = (command) => spawnSync(process.execPath, [path.join(tmp, 'tools', 'hooks', 'guard-bash.mjs')], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8' });
    const bad = hook(`echo x > ${R}/x.txt`); assert.equal(bad.status, 2, bad.stderr); assert.match(bad.stderr, /scratch/i);
    assert.equal(hook(`echo x > ${R}/dev1/x.txt`).status, 0);
  } finally { fs.rmSync(tmp, { recursive: true }); }
});

// ---------------------------------------------------------------- scratch root: Write/Edit path hook

test('scratch guard (Write/Edit): the same allow-list on file_path, normalised', async () => {
  const check = await pathCheck(); const root = good();
  try {
    for (const f of [`${R}/dev1/a.md`, `${R}/dev2/T-1/tools/x.mjs`, `${R}/qa/r.txt`, `${R}/tech-lead/d.md`, '/home/u/planning/tracking/x.md', '/tmp/other/x'])
      assert.equal(check(f, root), null, `should allow: ${f}`);
    for (const f of [`${R}/x.bak`, `${R}/./x`, `${R}//x`, `${R}/dev1/../x`, `${R}/dev1/../../scratchpad/x`, `${R}/dev2.txt`, `${R}/dev3/a`, `${R}/Dev1/a`, `${R}/qa-notes.md`]) {
      const why = check(f, root); assert.ok(why, `should block: ${f}`); assert.match(why, /scratch/i);
    }
  } finally { fs.rmSync(root, { recursive: true }); }
});

test('scratch guard (Write/Edit): no config = scratch paths blocked with the reason, other paths pass', async () => {
  const check = await pathCheck(); const root = hookRoot(null);
  try {
    const why = check(`${R}/dev1/a.md`, root); assert.ok(why); assert.match(why, /config|scratchRoot/i);
    assert.equal(check('/home/u/planning/tracking/x.md', root), null);
  } finally { fs.rmSync(root, { recursive: true }); }
});

test('scratch guard (Write/Edit): as a hook it reads tool_input.file_path and exits 2 on a root slip', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't225w-'));
  try {
    fs.cpSync(path.join(SRC, 'tools'), path.join(tmp, 'tools'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'config')); fs.writeFileSync(path.join(tmp, 'config', 'team.json'), JSON.stringify({ developers: 2, models: MODELS, scratchRoot: PATTERN }));
    const hook = (file_path) => spawnSync(process.execPath, [path.join(tmp, 'tools', 'hooks', 'guard-path.mjs')], { input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path, content: 'x' } }), encoding: 'utf8' });
    const bad = hook(`${R}/report.md`); assert.equal(bad.status, 2, bad.stderr); assert.match(bad.stderr, /scratch/i);
    const ok = hook(`${R}/dev2/report.md`); assert.equal(ok.status, 0, ok.stderr);
  } finally { fs.rmSync(tmp, { recursive: true }); }
});

// ---------------------------------------------------------------- the tool on a throwaway project

function project(cfgPatch = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't225-'));
  for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
  fs.mkdirSync(path.join(tmp, 'tracking'), { recursive: true }); fs.writeFileSync(path.join(tmp, 'tracking', 'tasks.jsonl'), '');
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { remote: 'remote.git', pool: { ...cfg.pool, dir: 'pool', copies: ['wcx'] },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] } }, cfgPatch);
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed); gitIn(seed, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(seed, 'docs')); fs.writeFileSync(path.join(seed, 'docs', 'a.md'), 'a\n'); gitIn(seed, 'add', 'docs'); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wc = path.join(tmp, 'pool', 'wcx'); gitIn(tmp, 'clone', '-q', 'remote.git', wc);
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store') };
  const team = (...a) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 60_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), text); };
  return { tmp, wc, team, write, done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

test('doctor: lists scratch-root entries outside the allow-list, deletes nothing', () => {
  const p = project({ developers: 2 });
  try {
    const cfgFile = path.join(p.tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    cfg.scratchRoot = path.join(p.tmp, 'claude-*', 's', '*', 'scratchpad'); fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    const root = path.join(p.tmp, 'claude-1000', 's', '42', 'scratchpad');
    for (const d of ['dev1/T-1', 'qa', 'coordinator', 'dev9', 'Dev2', 'dev0', 'dev03']) fs.mkdirSync(path.join(root, d), { recursive: true });
    for (const f of ['stray.txt', 'm1.diff', 'dev1/fine.txt']) fs.writeFileSync(path.join(root, f), 'x');
    const r = p.team('doctor'); const out = r.out;
    for (const n of ['stray.txt', 'm1.diff', 'Dev2', 'dev0', 'dev03']) assert.match(out, new RegExp(`\\b${n.replace('.', '\\.')}\\b`), `lists ${n}: ${out}`);
    const flagged = out.split('\n').filter((l) => /stray\.txt|m1\.diff|Dev2/.test(l)).join('\n');
    assert.doesNotMatch(flagged, /\bdev1\b|\bqa\b|\bcoordinator\b/, 'allowed folders are not listed');
    // The glob is machine-wide: dev9 in a 2-developer project is another team's agent folder (init.test.mjs case).
    assert.doesNotMatch(flagged, /\bdev9\b/, 'a dev<N> folder beyond this project is not judged by doctor');
    // ...but the guard still refuses it to this project's agents.
    assert.match(guard(`touch ${root}/dev9/x`, p.tmp) || '', /not inside an agent folder/);
    for (const f of ['stray.txt', 'm1.diff', 'dev9', 'Dev2', 'dev0', 'dev03', 'dev1/fine.txt']) assert.ok(fs.existsSync(path.join(root, f)), `${f} kept`);
  } finally { p.done(); }
});

test('tier: a valid base still prints the tier', () => {
  const p = project();
  try {
    gitIn(p.wc, 'checkout', '-q', '-b', 'T-001-x'); fs.writeFileSync(path.join(p.wc, 'docs', 'b.md'), 'b\n'); gitIn(p.wc, 'add', 'docs'); gitIn(p.wc, 'commit', '-q', '-m', 'w');
    const r = p.team('tier', '--wc', p.wc); assert.equal(r.status, 0, r.out); assert.match(r.stdout, /^tier 0 /m);
  } finally { p.done(); }
});

test('tier: a missing base or revision = one line saying what is missing, exit 2, no tier printed', () => {
  const p = project();
  try {
    const bare = path.join(p.tmp, 'empty'); fs.mkdirSync(bare); gitIn(bare, 'init', '-q', '-b', 'main'); // no commit, no origin
    const noOrigin = path.join(p.tmp, 'noorigin'); fs.mkdirSync(noOrigin); gitIn(noOrigin, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(noOrigin, 'a'), 'a'); gitIn(noOrigin, 'add', 'a'); gitIn(noOrigin, 'commit', '-q', '-m', 'a');
    const plain = path.join(p.tmp, 'plain'); fs.mkdirSync(plain);
    for (const [args, names] of [[['--wc', p.wc, '--base', 'nosuchref'], /nosuchref/], [['--wc', noOrigin], /origin\/main/],
      [['--wc', bare], /HEAD|commit|origin\/main/i], [['--wc', plain], /git|repositor/i]]) {
      const r = p.team('tier', ...args); const what = args.join(' ');
      assert.equal(r.status, 2, `${what}: ${r.out}`);
      assert.equal(r.out.trim().split('\n').length, 1, `${what}: one line, no stack: ${r.out}`);
      assert.match(r.out, names, what); assert.doesNotMatch(r.out, /\btier [0-9]/, `${what}: no tier from a failed diff`);
    }
  } finally { p.done(); }
});

test('tier (T-271): a base not found is named as such, with the way out', () => {
  const p = project();
  try {
    const r = p.team('tier', '--wc', p.wc, '--base', 'nosuchref'); assert.equal(r.status, 2, r.out);
    assert.match(r.out, /base nosuchref not found/, r.out); assert.match(r.out, /--base/, 'says how to pass another base');
  } finally { p.done(); }
});

// ---------------------------------------------------------------- doctor and archive count the same entries

const entries = (n, bullets = 4) => Array.from({ length: n }, (_, i) => `## 2026-12-0${(i % 9) + 1} entry ${i + 1}\n${Array.from({ length: bullets }, (__, j) => `- point ${j + 1}`).join('\n')}\n`).join('\n');
const budgetCfg = (cfg) => ({ budgets: { ...cfg.budgets, decisionsEntries: 3, sessionLogEntries: 3 } });

for (const file of ['decisions.md', 'session-log.md']) {
  test(`doctor/archive (${file}): one count = "## " entries; bullets inside an entry are not entries`, () => {
    const base = JSON.parse(fs.readFileSync(path.join(SRC, 'config', 'team.json'), 'utf8'));
    const p = project(budgetCfg(base));
    try {
      p.write(`tracking/${file}`, `# ${file}\n\n${entries(3)}`);
      assert.doesNotMatch(p.team('doctor').out, new RegExp(`${file.replace('.', '\\.')}: \\d+ entries`), '3 entries = the budget, not over it');
      p.write(`tracking/${file}`, `# ${file}\n\n${entries(5)}`);
      assert.match(p.team('doctor').out, new RegExp(`${file.replace('.', '\\.')}: 5 entries > 3`));
      const a = p.team('archive'); assert.equal(a.status, 0, a.out);
      const left = fs.readFileSync(path.join(p.tmp, 'tracking', file), 'utf8').match(/^## /gm).length; assert.equal(left, 3, 'archive keeps the budget');
      assert.doesNotMatch(p.team('doctor').out, new RegExp(`${file.replace('.', '\\.')}: \\d+ entries`), 'after archive doctor agrees: nothing over');
    } finally { p.done(); }
  });
}

// ---------------------------------------------------------------- T-271: T-225 round-2 minors (dev3, dev4 reviews)

test('scratch guard (Bash, T-271): // or /./ inside the root prefix is the same root', () => {
  const root = good();
  const [a, b] = [R.replace('/tmp/', '/tmp//'), R.replace('/s/', '/./s/')];
  const c = R.replace('/scratchpad', '//scratchpad');
  try {
    for (const x of [a, b, c]) {
      assert.ok(guard(`echo x > ${x}/x.bak`, root), `should block: ${x}/x.bak`);
      assert.equal(guard(`echo x > ${x}/dev1/a`, root), null, `should allow: ${x}/dev1/a`);
    }
  } finally { fs.rmSync(root, { recursive: true }); }
});

test('scratch guard (Bash, T-271): a path split by quotes is judged as the shell joins it', () => {
  const root = good();
  try {
    for (const c of [`cat "${R}/"x`, `cat ${R}/"x"`, `cat "${R}"/x`, `cat '${R}'/x.bak`, `cat ${R}/'x'`, `cp a "${R}"/"x"`])
      assert.ok(guard(c, root), `should block: ${c}`);
    for (const c of [`cat "${R}/"dev1/a`, `cat "${R}"/dev1/a`, `cat ${R}/"dev1"/a`, `cat '${R}'/qa/a`, `ls "${R}"`, `ls '${R}' && ls`])
      assert.equal(guard(c, root), null, `should allow: ${c}`);
  } finally { fs.rmSync(root, { recursive: true }); }
});

function doctorRoot(p, cfgPatch) {
  const cfgFile = path.join(p.tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { scratchRoot: path.join(p.tmp, 'claude-*', 's', '*', 'scratchpad') }, cfgPatch(cfg)); fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const root = path.join(p.tmp, 'claude-1000', 's', '42', 'scratchpad'); fs.mkdirSync(root, { recursive: true });
  return root;
}
const strayLines = (out) => out.split('\n').filter((l) => /outside the agent folders/.test(l)).join('\n');

test('doctor (T-271): a playbook role folder this project lacks is another team\'s (not listed); other names still are', () => {
  const p = project({ developers: 2 });
  try {
    // this project has no ux and no security-gate role; another project on the machine may
    const root = doctorRoot(p, (cfg) => { const m = { ...cfg.models }; delete m.ux; delete m['security-gate']; return { models: m }; });
    for (const d of ['ux', 'security-gate', 'designer', 'qa']) fs.mkdirSync(path.join(root, d));
    const out = strayLines(p.team('doctor').out);
    assert.match(out, /\bdesigner\b/, `an unknown name is listed: ${out}`);
    assert.doesNotMatch(out, /\bux\b|security-gate|\bqa\b/, out);
    assert.ok(guard(`touch ${root}/ux/x`, p.tmp), 'the guard still refuses a role this project lacks');
  } finally { p.done(); }
});

test('doctor (T-271): a plain file named dev<N> is a stray (only folders are another team\'s)', () => {
  const p = project({ developers: 2 });
  try {
    const root = doctorRoot(p, () => ({}));
    fs.writeFileSync(path.join(root, 'dev9'), 'x'); fs.mkdirSync(path.join(root, 'dev8'));
    const out = strayLines(p.team('doctor').out);
    assert.match(out, /\bdev9\b/, `a loose file named dev9 is listed: ${out}`);
    assert.doesNotMatch(out, /\bdev8\b/, 'a dev<N> folder beyond the count is another team\'s');
  } finally { p.done(); }
});

test('doctor (T-271): a bad scratchRoot value is one line naming it; the guards block scratch paths meanwhile', () => {
  const p = project({ scratchRoot: 'relative/scratchpad' });
  try {
    const out = p.team('doctor').out;
    assert.match(out, /scratch root unknown: [^\n]*relative\/scratchpad[^\n]*the guards block/, out);
    assert.ok(guard(`cat ${R}/dev1/a`, p.tmp), 'never pass unknown');
  } finally { p.done(); }
});

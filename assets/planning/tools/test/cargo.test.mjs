// Cargo settings the tool sets on its runs (T-038): jobs cap from config, no shared build output, doctor lines, slot quoting.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { env, runEnv, problems, shellJoin, STRIP } from '../lib/cargo.mjs';
import { hermeticConfig } from './helpers/plan.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const live = { jobs: 3, configRoots: [] }; // the Rust stack's default (init --stack rust)
const good = { jobs: 3, configRoots: [] };
// The 7 shared-output variables, written out (not derived from STRIP), so a name dropped from STRIP fails a test
const ALL7 = ['CARGO_BUILD_BUILD_DIR', 'CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER', 'CARGO_BUILD_RUSTC_WRAPPER', 'CARGO_BUILD_TARGET_DIR',
  'CARGO_TARGET_DIR', 'RUSTC_WORKSPACE_WRAPPER', 'RUSTC_WRAPPER'];
const SHARED = Object.fromEntries(ALL7.map((k) => [k, `/shared/${k}`]));

test('cargo env: only the jobs cap; bad values left out', () => {
  assert.deepEqual(env(good), { CARGO_BUILD_JOBS: '3' });
  assert.deepEqual(env(undefined), {});
  for (const jobs of [0, -1, 2.5, '3', null]) assert.deepEqual(env({ ...good, jobs }), {}, `jobs ${jobs}`);
  assert.deepEqual(env({ ...good, buildDir: '~/x/b', wrapper: '/usr/bin/sccache' }), { CARGO_BUILD_JOBS: '3' }, 'old keys are never applied');
});

test('run env: no inherited target dir, build dir or compiler wrapper reaches a run (owner: never shared)', () => {
  assert.deepEqual([...STRIP].sort(), ALL7);
  assert.deepEqual(runEnv({ PATH: '/bin', CARGO_BUILD_JOBS: '99', ...SHARED }, good), { PATH: '/bin', CARGO_BUILD_JOBS: '3' });
  assert.deepEqual(runEnv({ PATH: '/bin', ...SHARED }, live), { PATH: '/bin', CARGO_BUILD_JOBS: String(live.jobs) }, 'the live config adds only the cap');
});

test('cargo config: the live config caps jobs and passes doctor', () => {
  assert.ok(Number.isInteger(live.jobs) && live.jobs > 0);
  assert.deepEqual(problems({ ...live, configRoots: [] }, SRC), []);
});

test('cargo doctor: missing cap, shared-output settings in config or a config.toml', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-test-'));
  try {
    const has = (c, re) => problems(c, tmp).some((l) => re.test(l));
    assert.deepEqual(problems(undefined, tmp), [], 'cargo settings are optional: only Rust projects have them');
    assert.ok(has({ ...good, jobs: undefined }, /no cargo.jobs/));
    assert.ok(has({ ...good, jobs: 0 }, /whole number/));
    for (const k of ['buildDir', 'wrapper', 'targetDir']) assert.ok(has({ ...good, [k]: 'x' }, new RegExp(`cargo\\.${k} is not a setting`)), k);
    assert.deepEqual(problems(good, tmp), []);
    assert.deepEqual(problems({ _doc: 'x', ...good }, tmp), []);

    const root = (name, toml) => { const d = path.join(tmp, name, '.cargo'); fs.mkdirSync(d, { recursive: true }); if (toml !== null) fs.writeFileSync(path.join(d, 'config.toml'), toml); return name; };
    const roots = [root('ok', '[build]\njobs = 3\n'), root('shared', '[build]\njobs = 3\ntarget-dir = "/x/t"\n'),
      root('nocap', '[build]\n# jobs = 3\n'), root('missing', null), root('bd', '[build]\njobs = 2\nbuild-dir = "/x/{workspace-path-hash}"\n'),
      root('wrap', '[build]\njobs = 2\n  rustc-wrapper = "sccache"\n'), root('wwrap', '[build]\njobs = 2\nrustc-workspace-wrapper = "x"\n')];
    const lines = problems({ ...good, configRoots: [...roots, path.join(tmp, 'absent')] }, tmp);
    const about = (n) => lines.filter((l) => l.includes(`${path.sep}${n}${path.sep}.cargo`));
    assert.deepEqual(about('ok'), []);
    assert.match(about('shared').join(), /sets target-dir/);
    assert.match(about('nocap').join(), /no jobs cap/); assert.match(about('missing').join(), /no jobs cap/); assert.match(about('absent').join(), /no jobs cap/);
    assert.match(about('bd').join(), /sets build-dir/, 'even a per-workspace build dir: output must stay in the clone');
    assert.match(about('wrap').join(), /sets rustc-wrapper/); assert.match(about('wwrap').join(), /sets rustc-workspace-wrapper/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('slot quoting: several arguments reach the command as given; one argument is shell text', () => {
  const echo = (args) => spawnSync(shellJoin(args), { shell: '/bin/bash', encoding: 'utf8' }).stdout;
  assert.equal(echo(['bash', '-c', 'cd / && pwd']), '/\n', 'bash -c "cd / && pwd" keeps its quoting');
  assert.equal(echo(['printf', '%s|', "it's", 'a b', '$HOME', '']), "it's|a b|$HOME||");
  assert.equal(echo(['X=1', 'bash', '-c', 'echo $X']), '1\n', 'a leading assignment stays an assignment');
  assert.equal(echo(['echo a && echo b']), 'a\nb\n');
});

test('team slot runs with the cargo settings and keeps quoting (subprocess, copied tool)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-slot-'));
  try {
    for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
    const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    cfg.cargo = { ...good, jobs: 2 }; fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    const e = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), CARGO_BUILD_JOBS: '99', ...SHARED };
    const r = spawnSync(process.execPath, ['tools/team.mjs', 'slot', 't', '--holder', 'test', '--', 'bash', '-c', 'cd / && echo "$CARGO_BUILD_JOBS|$PWD|${CARGO_TARGET_DIR-}${CARGO_BUILD_TARGET_DIR-}${CARGO_BUILD_BUILD_DIR-}${RUSTC_WRAPPER-}${CARGO_BUILD_RUSTC_WRAPPER-}${RUSTC_WORKSPACE_WRAPPER-}${CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER-}|"'],
      { cwd: tmp, encoding: 'utf8', env: e });
    assert.equal(r.status, 0, r.stderr);
    // all 7 set in the caller's env and echoed: a name dropped from STRIP reaches the run and shows here (T-071)
    assert.equal(r.stdout.trim(), '2|/||', 'jobs from config; inherited target dirs, build dir and all 4 wrappers dropped');
    const log = fs.readFileSync(path.join(tmp, 'state', 'logs', 'slots.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(log.length, 1); assert.ok(log[0].heldMs >= 0 && log[0].waitedMs >= 0, 'slot log has wait and hold');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('tool friction (T-038): --wc takes a pool name; agent stop needs --tokens N or unknown', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'friction-'));
  try {
    for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
    const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    cfg.pool = { ...cfg.pool, dir: 'pool', copies: ['wcx'] }; fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    const wc = path.join(tmp, 'pool', 'wcx'); fs.mkdirSync(wc, { recursive: true });
    const git = (...a) => spawnSync('git', a, { cwd: wc, encoding: 'utf8' });
    git('init', '-q'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'a');
    fs.writeFileSync(path.join(wc, 'x.md'), 'x'); git('add', 'x.md'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'b');
    const team = (...a) => spawnSync(process.execPath, [path.join(tmp, 'tools', 'team.mjs'), ...a], { cwd: path.join(tmp, 'tools'), encoding: 'utf8', env: { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store') } });
    const t = team('tier', '--wc', 'wcx', '--base', 'HEAD~1');   // run from another folder: the name must not resolve against it
    assert.equal(t.status, 0, t.stderr); assert.match(t.stdout, /files 1/);
    team('agent', 'start', 'd', '--role', 'developer');
    for (const bad of [[], ['--tokens'], ['--tokens', 'lots'], ['--tokens', '12k']]) assert.match(team('agent', 'stop', 'd', ...bad).stderr, /--tokens N/, `refused: ${bad.join(' ')}`);
    assert.match(team('agent', 'list').stdout, /"d"/, 'a refused stop keeps the agent');
    assert.equal(team('agent', 'stop', 'd', '--tokens', 'unknown').status, 0);
    team('agent', 'start', 'e', '--role', 'qa');
    assert.equal(team('agent', 'stop', 'e', '--tokens', '1_200').status, 0);
    const log = fs.readFileSync(path.join(tmp, 'state', 'logs', 'agents.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(log.map((l) => l.tokens), [undefined, 1200]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('team nightly: the check runs capped in the clean clone, and clone and build output leave nothing behind (subprocess)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-nightly-'));
  try {
    for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
    const src = path.join(tmp, 'src'); fs.mkdirSync(src);
    const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
    g(src, 'init', '-q'); g(src, 'commit', '-q', '--allow-empty', '-m', 'a'); g(tmp, 'clone', '-q', '--bare', 'src', 'remote.git');
    const seen = path.join(tmp, 'seen.txt'); const scratch = path.join(tmp, 'scratch'); fs.mkdirSync(scratch);
    const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    cfg.remote = 'remote.git'; cfg.cargo = { ...good, jobs: 2 };
    cfg.commands = { ...cfg.commands, install: '', nightly: `mkdir -p target/debug && echo built > target/debug/out && echo "$CARGO_BUILD_JOBS|$CARGO_BUILD_BUILD_DIR|$CARGO_TARGET_DIR|$RUSTC_WRAPPER|$PWD" > ${seen}` };
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    const r = spawnSync(process.execPath, ['tools/team.mjs', 'nightly', 'run'], { cwd: tmp, encoding: 'utf8', env: { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TMPDIR: scratch, ...SHARED } });
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /NIGHTLY green/);
    const [jobs, bd, td, wr, pwd] = fs.readFileSync(seen, 'utf8').trim().split('|');
    assert.deepEqual([jobs, bd, td, wr], ['2', '', '', '']);
    assert.ok(pwd.startsWith(scratch), `ran in the clean clone (${pwd})`);
    assert.deepEqual(fs.readdirSync(scratch), [], 'the clone and its target/ are removed');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('team nightly: a check that throws (no nightly command) still removes its clone (subprocess)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cargo-nightly-throw-'));
  try {
    for (const d of ['tools', 'config']) fs.cpSync(path.join(SRC, d), path.join(tmp, d), { recursive: true }); hermeticConfig(tmp);
    const src = path.join(tmp, 'src'); fs.mkdirSync(src);
    const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });
    g(src, 'init', '-q'); g(src, 'commit', '-q', '--allow-empty', '-m', 'a'); g(tmp, 'clone', '-q', '--bare', 'src', 'remote.git');
    const scratch = path.join(tmp, 'scratch'); fs.mkdirSync(scratch);
    const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    cfg.remote = 'remote.git'; cfg.cargo = { ...good, jobs: 2 }; cfg.commands = { ...cfg.commands, install: '', nightly: '' };
    fs.writeFileSync(cfgFile, JSON.stringify(cfg));
    const r = spawnSync(process.execPath, ['tools/team.mjs', 'nightly', 'run'], { cwd: tmp, encoding: 'utf8', env: { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TMPDIR: scratch } });
    assert.notEqual(r.status, 0); assert.match(r.stderr, /no commands\.nightly/, 'the check threw');
    assert.deepEqual(fs.readdirSync(scratch), [], 'the clone is removed anyway');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

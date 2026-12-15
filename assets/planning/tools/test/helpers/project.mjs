// A hermetic planning project with a product remote and pool copies (T-414 tests; D-089 fixture rule): fixturePlan lays
// the code and the fixture tracking, the config points at a temp remote and pool, and every command runs the copied
// tool or hook. Real git, the real store; nothing reads the live tracking or the real pool.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixturePlan } from './plan.mjs';

export const ID = { 'user.name': 't', 'user.email': 't@t' };
export const gitIn = (cwd, ...a) => spawnSync('git', [...Object.entries(ID).flatMap(([k, v]) => ['-c', `${k}=${v}`]), ...a], { cwd, encoding: 'utf8' });
const write = (cwd, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true }); fs.writeFileSync(path.join(cwd, f), c); } };

/** The OD-031 entry as the owner wrote it (archive/owner-decisions.md), holding the literal the waiver needs. */
export const OD031 = '\n## OD-031 Tier 2 E2E rows: tester\nStatus: decided (owner, 2026-12-09): (b).\nE2E rows (area integration, owned by QA) need no separate tester: `tests=waived:OD-031`. The reviewer must show at\nleast one mutation of the code under test that turns the E2E test red before approving.\n';
export const SEED = { 'docs/readme.md': 'base\n', 'scripts/check.sh': '#!/bin/sh\nexit 0\n', 'scripts/test-check.sh': '#!/bin/sh\nexit 0\n', 'shared.txt': 'one\n', '.gitignore': 'target/\n' };

/** tasks: rows (defaults below); copies: pool copy names cloned from the remote; ods: text appended to owner-decisions.md. */
export function project(tasks = [], { copies = [], ods = OD031, rowDefaults = {} } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't414-')));
  fixturePlan(tmp);
  const cfgFile = path.join(tmp, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  Object.assign(cfg, { developers: 6, remote: 'remote.git', heavySlots: 2, pool: { ...cfg.pool, dir: 'pool', copies },
    commands: { install: '', handoff: 'true', gate: 'true', nightly: 'true' }, cargo: { jobs: 2, configRoots: [] },
    scratchRoot: `${tmp}/s/*/scratchpad` });
  fs.writeFileSync(cfgFile, JSON.stringify(cfg));
  const tf = path.join(tmp, 'tracking', 'tasks.jsonl');
  fs.writeFileSync(tf, tasks.map((t) => JSON.stringify({ tier: 1, path: 'light', kind: 'product', area: 'platform', title: t.id, owner: 'dev1', reviewer: 'dev2', status: 'in-progress', ...rowDefaults, ...t })).join('\n') + (tasks.length ? '\n' : ''));
  fs.appendFileSync(path.join(tmp, 'tracking', 'owner-decisions.md'), ods);
  const seed = path.join(tmp, 'seed'); fs.mkdirSync(seed);
  gitIn(seed, 'init', '-q', '-b', 'main'); write(seed, SEED); gitIn(seed, 'add', ...Object.keys(SEED)); gitIn(seed, 'commit', '-q', '-m', 'base');
  gitIn(tmp, 'clone', '-q', '--bare', 'seed', 'remote.git');
  const wcs = Object.fromEntries(copies.map((c) => { const d = path.join(tmp, 'pool', c); gitIn(tmp, 'clone', '-q', 'remote.git', d); for (const [k, v] of Object.entries(ID)) gitIn(d, 'config', k, v); return [c, d]; }));
  const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store'), TEAM_WAIT_POLL_MS: '100', TEAM_TEST_DISK_PCT: '10' };
  delete env.TEAM_TEST_PROC_ROOT; delete env.TEAM_WC; delete env.TEAM_HOLDER;
  const tool = path.join(tmp, 'tools', 'team.mjs');
  const team = (...a) => { const r = spawnSync(process.execPath, [tool, ...a], { cwd: tmp, encoding: 'utf8', env, timeout: 90_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  /** The Bash hook as Claude Code runs it: JSON on stdin with the command and the session's cwd. */
  const hook = (command, cwd = tmp) => { const r = spawnSync(process.execPath, [path.join(tmp, 'tools', 'hooks', 'guard-bash.mjs')], { cwd, input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }), encoding: 'utf8', env, timeout: 30_000 }); return { ...r, out: `${r.stdout}${r.stderr}` }; };
  const tasksText = () => fs.readFileSync(tf, 'utf8');
  const rows = () => tasksText().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const row = (id) => rows().find((t) => t.id === id);
  const note = (id) => { const f = path.join(tmp, 'tracking', 'notes', `${id}.md`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
  const readLog = (name) => { const f = path.join(tmp, 'state', 'logs', `${name}.jsonl`); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
  const logsText = () => { const d = path.join(tmp, 'state', 'logs'); return fs.existsSync(d) ? fs.readdirSync(d).map((f) => fs.readFileSync(path.join(d, f), 'utf8')).join('\n') : ''; };
  const stateFile = path.join(tmp, 'store', 'state.json');
  const state = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  /** Writes the store directly (claims without agent start; no disk or tree checks involved). */
  const editState = (fn) => { team('status'); const s = { rev: 0, fence: 0, claims: {}, agents: {}, locks: {}, ...state() }; fn(s); fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(s)); };
  const claim = (wc, holder, task) => editState((s) => { s.claims[wc] = { holder, task, since: Date.now(), expiresAt: Date.now() + 3_600_000 }; });
  const mainSha = () => gitIn(tmp, '--git-dir', 'remote.git', 'rev-parse', 'refs/heads/main').stdout.trim();
  const remoteHas = (branch) => gitIn(tmp, '--git-dir', 'remote.git', 'rev-parse', '--verify', '-q', `refs/heads/${branch}`).status === 0;
  /** A branch `<branch>` from origin/main in copy `wc` with one commit changing `files` (pushed when asked). */
  const work = (wc, branch, files, { push = false } = {}) => {
    const d = wcs[wc]; gitIn(d, 'fetch', '-q', 'origin'); gitIn(d, 'checkout', '-q', '-b', branch, 'origin/main');
    write(d, files); gitIn(d, 'add', ...Object.keys(files)); gitIn(d, 'commit', '-q', '-m', `[dev1] ${branch.slice(0, 5)}: work`);
    if (push) { const r = gitIn(d, 'push', '-q', '-u', 'origin', `HEAD:refs/heads/${branch}`); if (r.status) throw new Error(r.stderr); }
  };
  /** Another landing: main moves on the remote with `files` changed. */
  let n = 0;
  const advanceMain = (files) => {
    const d = path.join(tmp, `main-${++n}`); gitIn(tmp, 'clone', '-q', 'remote.git', d);
    write(d, files); gitIn(d, 'add', ...Object.keys(files)); gitIn(d, 'commit', '-q', '-m', 'Land T-900: other work [t1]');
    const r = gitIn(d, 'push', '-q', 'origin', 'HEAD:refs/heads/main'); if (r.status) throw new Error(r.stderr);
    fs.rmSync(d, { recursive: true, force: true });
  };
  return { tmp, wcs, env, tool, team, hook, tasksText, rows, row, note, readLog, logsText, state, editState, claim, mainSha, remoteHas, work, advanceMain,
    done: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

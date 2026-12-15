#!/usr/bin/env node
// team: the one CLI for the agent team. Zero dependencies; runs on Windows and Linux.
// Usage: node tools/team.mjs <command> [...]   (run with no command for help)
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import * as store from './lib/store.mjs';
import { classify as classifyWith } from './lib/tiers.mjs';
import * as disk from './lib/disk.mjs';
import * as procs from './lib/procs.mjs';
import * as areasLib from './lib/areas.mjs';
import * as cardsLib from './lib/cards.mjs';
import * as dash from './lib/dashboard.mjs';
import * as cargo from './lib/cargo.mjs';
import * as scratch from './lib/scratch.mjs';

const ROOT = store.ROOT;
const P = (...p) => path.join(ROOT, ...p);
const cfg = JSON.parse(fs.readFileSync(P('config', 'team.json'), 'utf8'));
const AREAS_FILE = P('config', 'areas.json');
const areasDoc = () => (fs.existsSync(AREAS_FILE) ? JSON.parse(fs.readFileSync(AREAS_FILE, 'utf8')) : { areas: [] });
const AREAS = areasLib.load(areasDoc());
const areaByName = (n) => AREAS.find((a) => a.name === n);
const TASKS = P('tracking', 'tasks.jsonl');
const NOTES = P('tracking', 'notes');
const LOGS = P('state', 'logs');
const MIN = 60_000;
const STATUSES = ['to-do', 'in-progress', 'in-review', 'changes-requested', 'approved', 'merged',
  'qa-passed', 'qa-failed', 'accepted', 'done', 'paused', 'rework'];

// ---------------------------------------------------------------- helpers
class TeamError extends Error { constructor(m, c) { super(m); this.code = c; } }
function die(msg, code = 1) { throw new TeamError(msg, code); } // throw, so finally-blocks release mutexes/leases
function parse(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { opt._rest = argv.slice(i + 1); break; }
    if (a.startsWith('--')) {
      const k = a.slice(2); const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) opt[k] = true; else { opt[k] = v; i++; }
    } else pos.push(a);
  }
  return { pos, opt };
}
const stamp = (t = Date.now()) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');
const ago = (t) => `${Math.round((Date.now() - t) / MIN)}m`;
const left = (t) => `${Math.max(0, Math.round((t - Date.now()) / MIN))}m left`;
function git(args, cwd, opts = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
}
function tryGit(args, cwd, opts) { try { return { ok: true, out: git(args, cwd, opts) }; } catch (e) { return { ok: false, out: `${e.stdout || ''}${e.stderr || ''}` }; } }
function appendLog(name, obj) {
  fs.mkdirSync(LOGS, { recursive: true });
  fs.appendFileSync(path.join(LOGS, `${name}.jsonl`), JSON.stringify({ at: Date.now(), ...obj }) + '\n');
}
function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const remoteUrl = () => (/^[a-z]+:\/\/|^git@/.test(cfg.remote) ? cfg.remote : P(cfg.remote));
const wcPath = (name) => P(cfg.pool.dir, name);
// --wc takes a pool name (wc-1) or a path; a bare name resolved against the caller's folder crashed (retro inbox)
const resolveWc = (w) => (cfg.pool.copies.includes(w) ? wcPath(w) : path.resolve(w));
// Every command the tool starts runs with the cargo settings of config/team.json (lib/cargo.mjs)
const runEnv = () => cargo.runEnv(process.env, cfg.cargo);
// Every command the tool starts (checks, slot runs, install) ends with the tool, children included (lib/run-guard.mjs;
// a killed tool left cargo running after its slot was freed: T-028 review). opts: cwd, stdio ('inherit' or captured).
const RUN_GUARD = P('tools', 'lib', 'run-guard.mjs');
const runCmd = (cmd, opts = {}) => spawnSync(process.execPath, [RUN_GUARD, String(process.pid)],
  { encoding: 'utf8', ...opts, env: { ...runEnv(), ...(opts.env || {}), TEAM_RUN_CMD: cmd } });
const lines = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').length : 0);
// A slot holder or waiter is gone when its process ended on this machine (killed runs never release; T-028)
const HOST = os.hostname();
function pidAlive(pid) {
  try { process.kill(pid, 0); } catch (e) { return e.code === 'EPERM'; }
  try { return !/^\d+ \(.*\) Z/s.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return true; } // a zombie has ended
}
const holderGone = (x) => Number.isInteger(x.pid) && x.pid > 0 && x.host === HOST && !pidAlive(x.pid);
const liveSlots = (s) => s.slots.filter((x) => x.expiresAt > Date.now() && !holderGone(x));
// Roles that only read: they use `git show origin/main:<path>`, never a clone (another agent's clone was switched mid-gate)
const READ_ONLY_ROLES = cfg.pool.readOnlyRoles || ['tech-lead', 'product-owner', 'ux', 'security-gate'];
const readOnly = (who, s = store.read()) => READ_ONLY_ROLES.includes(s.agents[who]?.role) || READ_ONLY_ROLES.includes(who);

// ---------------------------------------------------------------- pool copies: one rule decides (D-041, E-005)
// A copy is free only when nobody claims it (or its claimant has no running agent), no running agent works in it,
// and its tree is safe. Unknown, git error or timeout = not safe (fail closed). Time alone never frees a copy.
const GIT_TIMEOUT_MS = 10_000; // one git call outside a store transaction (pool list, doctor, clean)
// Inside a store transaction git runs against one deadline, so a hanging git never holds the mutex past others' wait
// (store.MUTEX_WAIT_MS) nor near the stale rule (store.STALE_MS): half the wait in all, 2 s per call; the rest fail closed.
const TXN_GIT_BUDGET_MS = Math.floor(store.MUTEX_WAIT_MS / 2);
const TXN_GIT_CALL_MS = 2_000;
let txnGitDeadline = 0; // set only while txn() runs
/** store.transact with the git deadline: every pool check, claim and release that runs git goes through here. */
function txn(fn) {
  return store.transact((s) => { txnGitDeadline = Date.now() + TXN_GIT_BUDGET_MS; try { return fn(s); } finally { txnGitDeadline = 0; } });
}
/** git with the time limit that applies now; no time left = fails at once, like a timeout (fail closed). */
function gitTimed(args, cwd) {
  const left = txnGitDeadline ? Math.min(TXN_GIT_CALL_MS, txnGitDeadline - Date.now()) : GIT_TIMEOUT_MS;
  if (left <= 0) return { ok: false, out: 'git time budget used up' };
  return tryGit(args, cwd, { timeout: left });
}
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep);
/** The pool copy whose folder holds the --wc / agent wc value w: pool name, path, trailing slash, symlink, symlinked
 *  parent, any subfolder or its .git (a subfolder slipped past an exact match: T-094 review B2). No git call. */
const poolNameOf = (w) => {
  if (!w) return undefined; if (cfg.pool.copies.includes(String(w))) return String(w);
  const real = realOr(resolveWc(String(w))); return cfg.pool.copies.find((c) => inside(real, realOr(wcPath(c))));
};
const sameCopy = (w, c) => poolNameOf(w) === c;
/** The clone's top-level folder for --wc: a pool copy's own folder, else git's top level (else the path as given). */
function wcTop(w) {
  const c = poolNameOf(w); if (c) return wcPath(c);
  const p = resolveWc(String(w)); const top = tryGit(['rev-parse', '--show-toplevel'], p, { timeout: GIT_TIMEOUT_MS });
  return top.ok && top.out ? top.out : p;
}
const nFiles = (n) => `${n} file${n === 1 ? '' : 's'}`;
/** Safe tree: nothing changed or untracked (ignored files do not count), HEAD on some origin/* ref, and HEAD equal to
 *  the recorded one when one is given. Returns { safe, head, files, reasons }. A copy not cloned yet is safe. */
function treeState(dir, recorded = '') {
  if (!fs.existsSync(dir)) return { safe: true, head: '', files: 0, reasons: [] };
  if (!fs.existsSync(path.join(dir, '.git'))) return { safe: false, head: '', files: 0, reasons: ['not a git clone'] };
  const bad = { safe: false, head: '', files: 0, reasons: ['git error or timeout'] };
  const st = gitTimed(['status', '--porcelain', '--untracked-files=all'], dir); if (!st.ok) return bad; // a hanging copy costs one call
  const hd = gitTimed(['rev-parse', '--verify', '-q', 'HEAD'], dir);
  if (!hd.ok || !/^[0-9a-f]{40,64}$/.test(hd.out)) return bad;
  const head = hd.out; const files = st.out ? st.out.split('\n').filter(Boolean).length : 0; const reasons = [];
  if (files) reasons.push(`${nFiles(files)} changed or untracked`);
  const on = gitTimed(['for-each-ref', '--count=1', '--contains', head, '--format=%(refname)', 'refs/remotes/origin'], dir);
  if (!on.ok) reasons.push('git error or timeout'); else if (!on.out) reasons.push(`HEAD ${head.slice(0, 10)} is on no origin branch (unpushed commits)`);
  if (recorded && recorded !== head) reasons.push(`HEAD moved since its release (${recorded.slice(0, 10)} → ${head.slice(0, 10)})`);
  return { safe: !reasons.length, head, files, reasons };
}
/** copyState(c, s) → { kind: 'free' | 'held' | 'blocked', holder, task, reason, files, head }. pool list, pool claim,
 *  doctor and clean use it; no second rule anywhere. */
function copyState(c, s) {
  const cl = s.claims[c];
  if (cl && s.agents[cl.holder]) return { kind: 'held', holder: cl.holder, task: cl.task || '', since: cl.since };
  // kept by agent stop for a pending landing (D-074 R2): held for its holder until the claim TTL
  if (cl?.pending === 'landing' && cl.expiresAt > Date.now()) return { kind: 'held', holder: cl.holder, task: cl.task || '', since: cl.since, pending: true };
  const inIt = Object.entries(s.agents).find(([, a]) => sameCopy(a.wc, c));
  if (inIt) return { kind: 'held', holder: inIt[0], task: inIt[1].task || '', since: inIt[1].since, unclaimed: true };
  const rec = s.copies?.[c]; const recorded = rec && (!cl || rec.at >= cl.since) ? rec.head || 'unknown' : '';
  const t = treeState(wcPath(c), recorded);
  if (t.safe) return { kind: 'free', head: t.head, ghost: cl?.holder };
  const why = [...t.reasons, ...(cl ? [`claim of ${cl.holder} ${cl.task || ''} with no running agent`.replace(/ +$/, '')] : [])];
  return { kind: 'blocked', reason: why.join('; '), files: t.files };
}
const stateLine = (c, st) => (st.kind === 'free' ? 'free' : st.kind === 'held'
  ? `${st.holder} ${st.task}${st.since ? ` ${ago(st.since)}` : ''}${st.unclaimed ? ' (running agent, no claim)' : ''}${st.pending ? ' (landing pending, agent stopped)' : ''}`.replace(/ +/g, ' ')
  : `blocked: ${st.reason}`);
/** Release copy c inside a transaction: record its HEAD (unknown = fail closed), free the claim, clear the agent's wc. */
function releaseCopy(s, c) {
  const hd = gitTimed(['rev-parse', '--verify', '-q', 'HEAD'], wcPath(c));
  const head = fs.existsSync(path.join(wcPath(c), '.git')) ? (hd.ok && hd.out) || 'unknown' : '';
  const holder = s.claims[c]?.holder;
  s.copies = s.copies || {}; if (head) s.copies[c] = { head, at: Date.now() }; else delete s.copies[c];
  delete s.claims[c];
  if (holder && s.agents[holder] && sameCopy(s.agents[holder].wc, c)) s.agents[holder].wc = '';
  return { wc: c, holder, head };
}
// ---------------------------------------------------------------- disk and live processes (D-098 items 1, 2, 4)
// Levels from budgets (defaults here). Test seams, as TEAM_STATE_DIR: TEAM_TEST_DISK_PCT replaces the measured use of
// the pool disk (not a number = unknown); TEAM_TEST_PROC_ROOT replaces /proc for the live-process scan.
const DISK_B = { ...disk.DISK_DEFAULTS, ...Object.fromEntries(Object.keys(disk.DISK_DEFAULTS).filter((k) => cfg.budgets?.[k] !== undefined).map((k) => [k, cfg.budgets[k]])) };
const DISK = { warn: DISK_B.diskWarnPct, stop: DISK_B.diskStopPct, targetMax: DISK_B.targetMaxGB * 1024 ** 3 };
const poolDir = () => P(cfg.pool.dir);
function poolUsage() {
  const fake = process.env.TEAM_TEST_DISK_PCT;
  if (fake !== undefined) { const n = Number(fake); return { usedPct: fake.trim() !== '' && Number.isFinite(n) ? n : null }; }
  let d = poolDir(); while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d); // the pool folder may not exist yet
  return disk.usage(d);
}
const diskAt = (u, level) => Number.isFinite(u.usedPct) && u.usedPct >= level;
const diskLine = (u) => `disk: ${disk.fmtPct(u.usedPct)} of the pool disk used${Number.isFinite(u.freeBytes) ? ` (${disk.fmtBytes(u.freeBytes)} free)` : ''}`;
const targetSizes = () => cfg.pool.copies.filter((c) => fs.existsSync(wcPath(c))).map((c) => ({ wc: c, bytes: disk.targetSize(wcPath(c)) }));
/** Idle (unclaimed) copies with a target/, largest first: [{ wc, bytes }] */
const idleTargets = (s, sizes = targetSizes()) => sizes.filter((x) => !s.claims[x.wc] && x.bytes > 0).sort((a, b) => b.bytes - a.bytes);
const idleList = (xs) => (xs.length ? xs.slice(0, 3).map((x) => `${x.wc} ${disk.fmtBytes(x.bytes)}`).join(', ') : 'no idle copy has a target/');
/** The tool process named in target.removing-<pid> still runs (its removal is in progress, not a leftover). */
function removerAlive(pid) {
  if (!(pid > 0) || !pidAlive(pid)) return false;
  try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('team.mjs'); } catch { return true; }
}
const procRoot = () => process.env.TEAM_TEST_PROC_ROOT || '/proc';
/** Live processes in a copy folder; null = not checked (no /proc). */
const liveInCopy = (dir) => procs.liveIn(dir, { procRoot: procRoot() });
const LIVE_LIMIT = 'a process started with its folder and arguments elsewhere is not seen';
/** After a copy is freed (pool release, agent stop, landing): print its live processes as a warning, and remove its
 *  target/ whole when the disk is at the warn level or target/ is over budgets.targetMaxGB. Never a claimed copy;
 *  never fails the release (a failed removal is a warning). */
function clearTargetIfShort(c) {
  try {
    const live = liveInCopy(wcPath(c));
    if (live?.length) {
      console.log(`warning: ${live.length} live process(es) in ${c}; target/ kept:\n${live.map(procs.procLine).join('\n')}`);
      return;
    }
    const u = poolUsage(); const size = disk.targetSize(wcPath(c));
    const short = diskAt(u, DISK.warn); const big = Number.isFinite(size) && size > DISK.targetMax;
    if (size === 0 || (!short && !big)) return;
    // still unclaimed at the rename (a claim between the release and here keeps its target/)
    const r = store.transact((s) => (s.claims[c] ? { skip: `claimed again by ${s.claims[c].holder}` } : disk.moveTargetAside(poolDir(), wcPath(c))));
    if (r.skip) return void console.log(`${c}: target/ kept (${r.skip})`);
    if (r.error) return void console.log(`warning: ${c}: target/ not removed (${r.error}); the release stands`);
    const err = disk.removeAside(r.moved);
    if (err) return void console.log(`warning: ${c}: ${path.basename(r.moved)} not fully removed (${err}); team clean --yes removes it; the release stands`);
    console.log(`${c}: target/ removed (${disk.fmtBytes(size)}; ${short ? `disk ${disk.fmtPct(u.usedPct)} >= ${DISK.warn}%` : `over ${DISK_B.targetMaxGB} GB`})`);
  } catch (e) { console.log(`warning: ${c}: target/ not cleared (${String(e.message || e).split('\n')[0]}); the release stands`); }
}
// claims log: claim, update, refuse, release, adopt, clash (the pool-clash metric counts from it; D-041)
const claimLog = (type, obj) => appendLog('claims', { type, ...obj });

// ---------------------------------------------------------------- tasks (single file, written only via this tool)
function loadTasks() { return readJsonl(TASKS); }
function saveTasks(ts) { fs.writeFileSync(TASKS + '.tmp', ts.map((t) => JSON.stringify(t)).join('\n') + (ts.length ? '\n' : '')); fs.renameSync(TASKS + '.tmp', TASKS); }
function normId(id) { const m = /^T?-?(\d+)$/i.exec(id || ''); if (!m) die(`bad task id: ${id}`); return `T-${m[1].padStart(3, '0')}`; }
function getTask(id) { return loadTasks().find((t) => t.id === normId(id)) || findArchived(normId(id)); }
function findArchived(id) { return readJsonl(P('archive', 'tasks.jsonl')).find((t) => t.id === id); }
function setTask(id, fields) {
  return store.exclusive(() => {
    const ts = loadTasks(); const t = ts.find((x) => x.id === normId(id));
    if (!t) die(`no live task ${id}`);
    if (fields.status && !STATUSES.includes(fields.status)) die(`bad status ${fields.status}; one of ${STATUSES.join(', ')}`);
    if (fields.tier !== undefined && Number(fields.tier) < Number(t.tier)) die(`tier is raise-only (${t.tier} → ${fields.tier} refused)`);
    if (fields.status === 'approved' && t.owner && fields.by && fields.by === t.owner) die('author cannot approve own task');
    if (fields.status === 'approved' && coauthorOf(t, fields.by)) die(`author cannot approve own task: ${builtPart(t, fields.by)}; nothing written`);
    if (fields.status === 'approved' && t.tests === E2E_WAIVER && fields.status !== t.status) { // the note path's rule, on the set path too
      const rev = noteBlocks(t.id).filter((b) => b.kind === 'REVIEW').at(-1);
      if (!rev || !/^result:\s*approved\b/i.test(rev.body.trim()) || mutationProblem(t, rev.body)) die(`status=approved on ${t.id}: the newest REVIEW block must be "Result: approved" with a "Mutation:" line (tests=${E2E_WAIVER}, OD-031, D-101); nothing written`);
    }
    const next = 'coauthors' in fields ? { ...t, coauthors: listOf(fields.coauthors) } : t;
    for (const k of ['reviewer', 'tester']) if (k in fields && coauthorOf(next, fields[k])) die(`${k}=${String(fields[k]).trim()} refused: ${builtPart(next, fields[k])}; nobody reviews or tests their own task; nothing written`);
    const why = peopleOnSet(t, fields); if (why) die(why); // check and write in one exclusive section (D-085)
    // a takeover past to-do keeps the earlier owner as a co-author (D-101 item 2), in this same write
    let ca = 'coauthors' in fields ? listOf(fields.coauthors) : listOf(t.coauthors);
    if ('owner' in fields && t.status !== 'to-do' && String(t.owner ?? '').trim() && !sameAgent(t.owner, fields.owner) && !ca.some((c) => sameAgent(c, t.owner))) ca = [...ca, String(t.owner).trim()];
    Object.assign(t, fields, { updated: stamp() }); delete t.by;
    if (ca.length || 'coauthors' in fields || t.coauthors !== undefined) t.coauthors = ca;
    if (t.tier !== undefined) t.tier = Number(t.tier);
    saveTasks(ts); return t;
  });
}
// ---------------------------------------------------------------- tier 2 full rows: three different people (D-085 item 2)
// Owner, reviewer and tester are configured agents and pairwise different (any letter case). A row that names one of
// the three at `task add` names all three (a row naming none is an unassigned queue row, X-28); a to-do row moves to
// in-progress, or its owner claims a copy for it, only with all three. A waiver (tests=waived:D-NNN|OD-NNN) lifts the tester
// only; owner ≠ reviewer stays. Rows already in-progress or later with no tester are judged as before (no new refusal).
const PEOPLE = ['owner', 'reviewer', 'tester'];
const threePeopleRow = (t) => Number(t.tier ?? 0) >= 2 && t.path === 'full';
const oldRow = (t) => !String(t.tester ?? '').trim() && !TESTS_WAIVER.test(String(t.tests || '')) && t.status !== 'to-do';
function peopleProblem(t, { all = false, start = false } = {}) {
  if (!threePeopleRow(t)) return null;
  const roles = TESTS_WAIVER.test(String(t.tests || '')) ? ['owner', 'reviewer'] : PEOPLE;
  const named = roles.filter((k) => String(t[k] ?? '').trim());
  const head = `${t.id || 'the new row'} is tier ${t.tier} full`;
  for (const k of named) if (!knownAgent(t[k])) return `${head}: ${k} "${t[k]}" is not a configured agent (${scratch.names(cfg).join(', ')}); nothing written`;
  for (let i = 0; i < named.length; i++) for (let j = i + 1; j < named.length; j++) {
    const [a, b] = [named[i], named[j]];
    if (sameAgent(t[a], t[b])) return `${head}: ${a} and ${b} are both ${String(t[a]).trim()}${t[a] === t[b] ? '' : ` (${t[b]})`}: owner, reviewer and tester are three different agents (D-085); nothing written`;
  }
  const missing = roles.filter((k) => !named.includes(k));
  if (missing.length && ((all && named.length) || start)) {
    return `${head}: ${start ? 'it starts' : 'a row that names one of them is written'} only with ${roles.join(', ')} named; no ${missing.join(', ')}${missing.includes('tester') ? ' (the tester writes the tests first: --tester / task set tester=X --by coordinator)' : ''} (D-085); nothing written`;
  }
  return null;
}
// task set: judged when it names a person, makes the row tier 2 full, or moves a to-do row to in-progress
// An old row (no tester yet) skips the checks unless the set names its tester: that set is judged like any other (D-085 2a).
function peopleOnSet(cur, fields) {
  if (oldRow(cur) && !('tester' in fields)) return null;
  const next = { ...cur, ...fields, tier: Number(fields.tier ?? cur.tier ?? 0) };
  const names = PEOPLE.some((k) => k in fields);
  const raised = threePeopleRow(next) && !threePeopleRow(cur);
  const start = fields.status === 'in-progress' && cur.status === 'to-do';
  return names || raised || start ? peopleProblem(next, { start }) : null;
}
function fmtTask(t) {
  return `${t.id} [${t.status}] t${t.tier ?? '?'} ${t.path || '?'} ${t.kind || '?'}${t.area ? ` @${t.area}` : ''} · ${t.owner || '-'}→${t.reviewer || '-'} · ${t.title}`;
}
function noteFile(id) { return path.join(NOTES, `${normId(id)}.md`); }
// Regular files in tracking/notes (a sub-folder or a vanished entry is not one); taskOnly: just T-NNN.md, the files
// note writes. Other entries (.gitkeep, README.md, a merge's .orig) are never read as a task (T-334, T-322 QA).
function noteFiles({ taskOnly = false } = {}) {
  let ents; try { ents = fs.readdirSync(NOTES, { withFileTypes: true }); } catch { return []; }
  return ents.filter((e) => e.isFile() && (!taskOnly || /^T-\d+\.md$/.test(e.name))).map((e) => e.name);
}
function appendNote(id, by, kind, text) {
  fs.mkdirSync(NOTES, { recursive: true });
  const f = noteFile(id);
  if (!fs.existsSync(f)) fs.writeFileSync(f, `# ${normId(id)} notes (append-only, newest last)\n`);
  fs.appendFileSync(f, `\n### ${stamp()} · ${by} · ${kind.toUpperCase()}\n${bodyText(text)}\n`);
}
// A body line that starts with "### " would split the file into a block of its own (a pasted header then counted as
// another agent's note, T-275): it is written indented by one space, which renders the same in Markdown.
const bodyText = (text) => text.trim().replace(/^###(?= )/gm, ' ###');
// Agent names and note kinds in a header: one word. A name differing only in letter case is the same agent (T-275).
const NOTE_WORD = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const sameAgent = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
// A configured agent: dev1..dev<developers> + the role keys of config models (one source: the scratch allow-list), any
// letter case (T-281). Notes by any other name are refused, and a TESTS block by one never counts.
const knownAgent = (name) => scratch.names(cfg).some((n) => sameAgent(n, name));
// Co-authors (D-101 item 2): earlier owners of a row taken over past to-do, from the owner history only. Stored as a
// list; a comma string is read too; a row without the field = none. coauthorOf: the stored name matching `name`, or ''.
const listOf = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((x) => String(x).trim()).filter(Boolean);
const coauthorOf = (t, name) => (String(name ?? '').trim() ? listOf(t?.coauthors).find((c) => sameAgent(c, name)) || '' : '');
const builtPart = (t, name) => `${coauthorOf(t, name)} built part of ${t.id} (co-author)`;
function tailNotes(id, n) {
  const f = noteFile(id); if (!fs.existsSync(f)) return '(no notes)';
  const blocks = fs.readFileSync(f, 'utf8').split(/\n(?=### )/).slice(1);
  return blocks.slice(-n).join('\n').trim() || '(no notes)';
}

// ---------------------------------------------------------------- tier 2: tests first by another agent (D-074 R3)
// A tier 2 full task needs a TESTS note block with a non-empty `Red:` line written by someone other than its owner
// (D-017 A4) before its owner claims a copy for it (early message), hands it off (the gate), or, for an area-less row,
// moves to in-review. Way out: only a coordinator waiver naming a decision with its basis (`tests=waived:D-NNN` or
// `waived:OD-NNN`, D-091 a), logged. One constant for every reader of `tests` (peopleProblem, oldRow, testsProblem, set).
const TESTS_WAIVER = /^waived:(D|OD)-\d{3,}$/;
// A waiver's basis (D-091 a, A1): the decision's own record holds the literal `waived:<id>`, not followed by a digit
// (waived:D-0500 is no basis for D-050; `waived:D-079 A7` is one). D-NNN: tracking/approvals/D-NNN.md; OD-NNN: its own
// `## OD-NNN` entry of tracking/owner-decisions.md, up to the next `## ` (W1), else of archive/owner-decisions.md
// (decided ODs are archived by design: T-414 ruling). A file that cannot be read = none (W2).
// Returns the matching lines (trimmed), [] = no basis. The check is per record, not per row: the note line shows it.
function odEntry(id) {
  for (const f of [P('tracking', 'owner-decisions.md'), P('archive', 'owner-decisions.md')]) {
    let text; try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const e = entriesOf(text).entries.find((x) => new RegExp(`^## ${id}(?!\\d)`).test(x)); if (e) return e;
  }
  return '';
}
function waiverBasis(value) {
  const m = /^waived:((D|OD)-\d{3,})$/.exec(String(value ?? '')); if (!m) return [];
  const id = m[1]; let text = '';
  try {
    if (m[2] === 'D') text = fs.readFileSync(P('tracking', 'approvals', `${id}.md`), 'utf8');
    else text = odEntry(id);
  } catch { return []; }
  const lit = new RegExp(`waived:${id}(?!\\d)`);
  return text.replace(/\r\n?/g, '\n').split('\n').filter((l) => lit.test(l)).map((l) => l.trim());
}
const BASIS_NOTE_CHARS = 200; // the first matching line, cut to this, goes into the note and the log row (W3)
// One waiver record for the hand waiver (task set tests=) and the E2E default at task add (D-101 item 1): the same log
// row and the same WAIVER note body, written by the coordinator.
const waiverLogRow = (id, value, by, line) => ({ task: normId(id), tests: value, by, basis: line });
const waiverNoteText = (value, line) => `tests=${value}: the tier 2 tests-first rule is waived (D-074 R3, D-091)\nbasis: ${line}`;
// E2E rows (area kind integration, tier 2 full, no --tester) are written waived by OD-031 (D-101 item 1); the measure
// that replaces the tester: a `Result: approved` review note on such a row carries a non-empty `Mutation:` line.
const E2E_WAIVER = 'waived:OD-031';
const e2eDefault = (t, tester) => areaByName(t.area)?.kind === 'integration' && Number(t.tier) >= 2 && t.path === 'full' && !String(tester ?? '').trim();
const MUTATION_LINE = /^Mutation:[ \t]*\S/m;
const mutationProblem = (t, text) => (t.tests === E2E_WAIVER && !MUTATION_LINE.test(String(text))
  ? `${t.id} is tests=${E2E_WAIVER} (E2E row, no tester): an approving review shows at least one mutation that turned the E2E test red, on a line starting "Mutation: <what you changed, what went red>" (OD-031, D-101); nothing written`
  : null);
const WAIVER_OPEN = ['to-do', 'in-progress', 'changes-requested', 'paused', 'rework']; // waiver clear: not yet used
const REVIEW_OR_LATER = ['in-review', 'approved', 'merged', 'qa-passed', 'accepted', 'done'];
function noteBlocks(id) {
  const f = noteFile(id); if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split(/\n(?=### )/).slice(1).map((b) => {
    const m = /^### ([^\n·]+) · ([^\n]+) · ([^\n·]+)\n?([\s\S]*)$/.exec(b);
    return m ? { by: m[2].trim(), kind: m[3].trim().toUpperCase(), body: m[4], header: b.slice(4, b.indexOf('\n') < 0 ? b.length : b.indexOf('\n')).trim() } : null;
  }).filter(Boolean);
}
// The one rule for a `Red:` line, used by the gate and the near-miss message (D-085 item 1): `Red: <text>`, or `Red:`
// alone with the text on the directly following lines (before the first blank line, at least one line that is not a
// code fence, a `### ` header or another `Word:` label; a fence line is skipped). CRLF reads as LF.
const FENCE_LINE = /^[ \t]*(```|~~~)/;
const LABEL_LINE = /^[ \t]*[A-Za-z][\w-]*:/;
// A literal backslash-n written before Red: in a one-line shell argument ("...\\nRed: ...") counts as a line break
// (T-479: two lost runs on T-462); nowhere else is the body changed.
const redText = (body) => String(body).replace(/\r\n?/g, '\n').replace(/\\n(?=[ \t]*Red:)/g, '\n');
function redLine(body) {
  const ls = redText(body).split('\n');
  for (let i = 0; i < ls.length; i++) {
    const m = /^[ \t]*Red:(.*)$/.exec(ls[i]); if (!m) continue;
    if (m[1].trim()) return 'same';
    for (let j = i + 1; j < ls.length && ls[j].trim(); j++) {
      if (FENCE_LINE.test(ls[j])) continue;
      if (/^### /.test(ls[j]) || LABEL_LINE.test(ls[j])) continue;
      return 'next';
    }
  }
  return null;
}
const hasRedLine = (body) => !!redLine(body);
// another agent = a configured one-word name that is not the owner's in any letter case (a name with " · " or a
// space is not; an unknown name, e.g. written before T-281, is not)
// With a tester named on the row (D-085 item 2d), only the tester's block counts (not "anyone but the owner").
const testerOf = (t) => (!TESTS_WAIVER.test(String(t.tests || '')) && String(t.tester ?? '').trim()) || '';
const byAnother = (b, t) => NOTE_WORD.test(b.by) && knownAgent(b.by) && !sameAgent(b.by, t.owner) && (!testerOf(t) || sameAgent(b.by, testerOf(t)));
// Why a block that looks like tests first does not count (X-29, T-322: notes were rewritten blind, T-276, T-280).
// A near miss = a TESTS block, or a block of any kind with a line that starts "Red"; first reason only.
function nearMiss(b, t) {
  const body = redText(b.body);
  const red = /^[ \t]*(Red\b.*)$/m.exec(body)?.[1].trim();
  const mid = !red && /\S[^\n]*?\bRed:/.exec(body);
  if (b.kind !== 'TESTS') {
    if (red && hasRedLine(body)) return `a ${b.kind} block, not TESTS (the Red line counts only in a TESTS block): write the same text again with --kind tests`;
    return red ? `a ${b.kind} block, not TESTS (the Red line counts only in a TESTS block)` : null;
  }
  if (!byAnother(b, t)) return sameAgent(b.by, t.owner) ? `written by the owner (${t.owner}): tests first are written by another agent`
    : !knownAgent(b.by) || !NOTE_WORD.test(b.by) ? `"${b.by}" is not a configured agent` : `written by ${b.by}, not the row's tester (${testerOf(t)})`;
  if (!red && mid) return `its "Red:" stands mid-line ("...${mid[0].slice(-40)}"): it counts only at the start of a line; put a line break before "Red:"`;
  if (!red) return 'no line starting "Red:"';
  if (!/^Red:/.test(red)) return `its red line "${red}" does not start "Red:"`;
  return 'its "Red:" line is empty and the lines directly under it hold no text (a blank line, end of block, only a fence, a header or another label): say what went red on the base';
}
function testsProblem(t, tier, before) {
  if (!t || Number(tier) < 2 || t.path !== 'full' || TESTS_WAIVER.test(String(t.tests || ''))) return null;
  const blocks = noteBlocks(t.id);
  if (blocks.some((b) => b.kind === 'TESTS' && byAnother(b, t) && hasRedLine(b.body))) return null;
  const who = testerOf(t) ? `its tester (${testerOf(t)})` : `someone other than its owner (${t.owner || '-'})`;
  const by = testerOf(t) || '<another agent>';
  const out = [`${t.id} is tier ${tier} full: ${before} needs a TESTS note block with a "Red:" line written by ${who}: tests first by another agent (D-074 R3, D-085). Only way out: a coordinator waiver naming a decision whose record holds the literal (task set ${t.id} tests=waived:D-NNN|OD-NNN --by coordinator; D-091)`,
    `Accepted forms (by ${testerOf(t) ? `the tester ${testerOf(t)}` : `a configured agent other than ${t.owner || 'the owner'}`}; kind tests; "Red:" first on its line, nothing before it), the text on the Red: line:`,
    `  team note ${t.id} --by ${by} --kind tests "Tests first: <files, what they assert>.`,
    '  Red: <N red on the base, each for the asserted reason>"',
    'or Red: alone on its line, the text on the line directly under it (no blank line between):',
    `  team note ${t.id} --by ${by} --kind tests "Tests first: <files, what they assert>.`,
    '  Red:',
    '  <N red on the base, each for the asserted reason>"'];
  const near = blocks.map((b) => [b, nearMiss(b, t)]).filter(([, why]) => why);
  if (near.length) out.push(`Near misses in ${t.id}'s note (none counts):`, ...near.map(([b, why]) => `  "${b.header}": ${why}`));
  return out.join('\n');
}

// ---------------------------------------------------------------- areas
function areaCard(name) {
  const a = areaByName(name); if (!a) return `area: ${name} (UNKNOWN: not in config/areas.json)`;
  // the check named is the command the gate runs for this area (it named <dir>/check.sh, which the gate never runs)
  const check = cfg.commands?.gate ? areaCheck(cfg.commands.gate, a) : 'full gate';
  const lines = [`area: ${a.name} (${a.kind}) · works only in: ${a.paths.join(' ')} · check: ${check}`];
  if (a.provides.length || a.consumes.length) lines.push(`contracts: provides ${a.provides.join(', ') || '-'} · consumes ${a.consumes.join(', ') || '-'}`);
  if (a.dir && !/^[a-z]+:\/\/|^git@/.test(cfg.remote)) {
    const brief = tryGit(['--git-dir', remoteUrl(), 'show', `${cfg.mainBranch}:${a.dir}/AREA.md`], ROOT);
    if (brief.ok) lines.push(`--- ${a.dir}/AREA.md (main)`, ...brief.out.split('\n').slice(0, 40));
    else if (tryGit(['--git-dir', remoteUrl(), 'cat-file', '-e', `${cfg.mainBranch}:${a.dir}`], ROOT).ok) lines.push(`(no AREA.md in ${a.dir} on main: the rules are CONTRIBUTING.md's)`);
  }
  return lines.join('\n');
}
// D-074 R3: the area's own Cargo.toml and the root Cargo.lock stay inside the area when the change is only internal
// path dependencies (lib/cargo.mjs allow-list). at = { wc, from, to }: the revisions the diff runs between. Any doubt
// (no crate dir, git error, parse failure) = not allowed, so the files stay `deps` changes. The tier is not touched.
function showAt(wc, rev, f) {
  try { return execFileSync('git', ['show', `${rev}:${f}`], { cwd: wc, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }); } catch { return null; }
}
function internalPathDeps(t, files, at) {
  const a = areaByName(t?.area); const ok = new Set();
  if (!a?.dir || !at?.wc) return ok;
  const toml = `${a.dir}/Cargo.toml`; if (!files.includes(toml)) return ok;
  const after = (f) => showAt(at.wc, at.to, f);
  if (!cargo.pathDepOnly(a.dir, showAt(at.wc, at.from, toml), after(toml), after).ok) return ok;
  ok.add(toml);
  if (files.includes('Cargo.lock')) {
    const globs = cargo.memberGlobs(after('Cargo.toml')) || []; const ls = tryGit(['ls-tree', '-r', '--name-only', at.to], at.wc);
    const members = (ls.ok ? ls.out.split('\n') : []).filter((f) => f.endsWith('/Cargo.toml'))
      .filter((f) => globs.some((g) => cargo.globMatch(g, f.slice(0, -'/Cargo.toml'.length)))).map((f) => cargo.packageName(after(f))).filter(Boolean);
    if (cargo.lockDepOnly(showAt(at.wc, at.from, 'Cargo.lock'), after('Cargo.lock'), cargo.packageName(after(toml)), members).ok) ok.add('Cargo.lock');
  }
  return ok;
}
function boundaryProblem(t, files, at) {
  const inner = internalPathDeps(t, files, at);
  const b = areasLib.boundary(files.filter((f) => !inner.has(f)), t?.area, AREAS, t?.paths); if (!b.outside.length && !b.unassigned.length) return null;
  const out = [`${t.id} is an "${t.area}" task; this change leaves the area:`];
  b.outside.slice(0, 8).forEach((x) => out.push(`  ${x.file}  (area ${x.area})`));
  b.unassigned.slice(0, 8).forEach((f) => out.push(`  ${f}  (no area: add its path to config/areas.json)`));
  if (t.paths) out.push(`extra files allowed for ${t.id}: ${areasLib.extraPaths(t.paths).join(', ')}`);
  out.push('Split it: a contract change is a "contracts" task, E2E is an "integration" task, other code is a task in its own area.');
  return out.join('\n');
}
function contractLines(files) {
  return areasLib.contractImpact(files, AREAS).map((c) => `contract ${c.contract}: provider ${c.providers.join(',') || '-'} · consumers to update ${c.consumers.join(',') || '-'}`);
}

// ---------------------------------------------------------------- tier classifier (rules as data)
const classify = (files) => classifyWith(files, JSON.parse(fs.readFileSync(P('config', 'tiers.json'), 'utf8')));
function changedFiles(wc, base) {
  const b = base || `origin/${cfg.mainBranch}`;
  return git(['diff', '--name-only', `${b}...HEAD`], wc).split('\n').filter(Boolean);
}

// ---------------------------------------------------------------- heavy-run slots
function withSlot(holder, prio, label, fn) {
  const id = `${holder}:${label}:${process.pid}`; const t0 = Date.now();
  const timeout = cfg.slotWaitTimeoutMin * MIN; let got = null, announced = false;
  while (!(got = store.trySlot(id, holder, prio, timeout, cfg.heavySlots, { pid: process.pid, host: HOST, gone: holderGone }))) {
    if (!announced) { console.log(`waiting for a heavy-run slot (${cfg.heavySlots} max)…`); announced = true; }
    if (Date.now() - t0 > timeout) { store.leaveQueue(id); appendLog('slots', { holder, label, waitedMs: Date.now() - t0, timeout: true }); die('slot wait timed out', 4); }
    store.sleep(3000);
  }
  const t1 = Date.now();
  try { return fn(); } finally { store.releaseSlot(got.token); appendLog('slots', { holder, label, waitedMs: got.waitedMs, heldMs: Date.now() - t1 }); }
}
function checkCommand(kind, task) {
  const raw = cfg.commands[kind]; if (!raw) die(`no commands.${kind} in config/team.json`);
  return areaCheck(raw, task && task !== 'nightly' ? areaByName(getTask(task)?.area) : null);
}
// A check command for an area: {dir} = its checkDir; no checkDir (platform, deps) = the whole run, --area dropped
function areaCheck(raw, a) {
  return a?.checkDir ? raw.replaceAll('{dir}', a.checkDir) : raw.replace(/\s*--area\s+\{dir\}/g, '').replaceAll('{dir}', '');
}
// Why a check went red (D-091 c), first match wins; no signature = change, nothing is "other" on judgment:
// flake (a knownFlakeSignatures hit, or the run was retried for one) · environment (an envFailureSignatures hit) ·
// merged-main (a landing gate red on a branch head that had a green hand-off) · change.
const RED_CAUSES = ['change', 'flake', 'environment', 'merged-main'];
function causeOf(kind, out, { retried, head, task } = {}) {
  if (retried || cfg.knownFlakeSignatures.some((x) => out.includes(x))) return 'flake';
  if ((cfg.envFailureSignatures || []).some((x) => out.includes(x))) return 'environment';
  if (kind === 'gate' && head && readJsonl(path.join(LOGS, 'runs.jsonl')).some((r) => r.kind === 'handoff' && r.pass && r.head === head && r.task === task)) return 'merged-main';
  return 'change';
}
// A failing check's output tail is kept on its runs row (T-479: an unexplained first hand-off red, T-412): the same
// last lines the run prints, capped in characters so one row stays small. A green row keeps none.
const TAIL_LINES = 40; const TAIL_CHARS = 8000;
const outTail = (out) => { const t = String(out).replace(/\n+$/, '').split('\n').slice(-TAIL_LINES).join('\n'); return t.length > TAIL_CHARS ? t.slice(-TAIL_CHARS) : t; };
// at: { head, main } as the caller knows them (land: the branch head before the merge and the main sha merged in, M1);
// default head = HEAD of the copy the check runs in.
function runCheck(kind, wc, holder, prio, task, at = {}) {
  const cmd = checkCommand(kind, task);
  const head = at.head || (tryGit(['rev-parse', 'HEAD'], wc).out.match(/^[0-9a-f]{40,64}$/) || [])[0];
  return withSlot(holder, prio, kind, () => {
    const run = () => { const t0 = Date.now(); const r = runCmd(cmd, { cwd: wc }); return { ...r, ms: Date.now() - t0, out: `${r.stdout || ''}${r.stderr || ''}` }; };
    let r = run(); let retried = false;
    if (r.status !== 0) {
      const sig = cfg.knownFlakeSignatures.find((s) => r.out.includes(s));
      const today = readJsonl(path.join(LOGS, 'runs.jsonl')).filter((x) => x.retry && Date.now() - x.at < 24 * 60 * MIN).length;
      if (sig && today < cfg.flakeRetriesPerDay) { console.log(`known flake signature "${sig}": one logged retry`); retried = sig; r = run(); }
    }
    const pass = r.status === 0;
    const tail = outTail(r.out);
    appendLog('runs', { kind, task, holder, ms: r.ms, pass, retry: retried || undefined, head, main: at.main,
      cause: pass ? undefined : causeOf(kind, r.out, { retried, head, task }), tail: pass ? undefined : tail });
    process.stdout.write(tail + '\n');
    if (!pass) console.log(`(this output tail is kept in state/logs/runs.jsonl, the ${kind} row of ${task || '-'}: field "tail")`);
    return r;
  });
}

// ---------------------------------------------------------------- commands
const C = {};

const HELP = `team <command>
  status                          one-screen state (read this, not the files)
  task add --title T [--story S] [--kind product|improvement] [--tier 0-2 (default: computed from --files or the area; never lower)] [--files a,b (paths the design names)] [--path light|full] [--area A] [--deps T-1,T-2] [--design D-NNN] [--owner A] [--reviewer B] [--tester C (tier 2 full: all three or none)] [--criteria C]
  task set <id> k=v ...           e.g. status=in-review reviewer=dev2 (coordinator / tools only); paths=a,b --by coordinator: extra exact files
  task show <id> [--notes N]      row + last N note blocks (default 3)
  task set <id> gateSelfTestNa="<reason>" --by coordinator   gate self-test not applicable: a comment-only scripts/check.sh change
                                  hands off and lands without scripts/test-check.sh, the reason in both notes; gateSelfTestNa= clears (D-098 A1)
  task set <id> tests=waived:D-NNN|OD-NNN --by coordinator   tests-first waiver; the decision's record must hold that literal (approvals/D-NNN.md or the OD's entry); the matching line goes into the note
  waiver clear <id> --by coordinator --why "<text>" [--tester devK]   remove an unused waiver (to-do, in-progress, changes-requested, paused, rework); past to-do needs a tester
  tasks [--status S] [--owner A]  compact list of live tasks
  note <id> --by A --kind K "text" | --stdin   append a note block; review/qa/acceptance verdicts move the status (-h/--help anywhere: this line, nothing written)
  next                            what to start now, in priority order (deps, designs, area limits, batches with work only)
  areas [--contract C]            the product map: areas, contracts provided/consumed, open and running work, hand-off queue use/depth
  area add <name> --kind app|service|lib [--dir D] [--model M]   new deployable + its scaffold task
  agent start <name> --role R --task T [--model M] | agent stop <name> --tokens N|unknown | agent list
  agent book <name> --run <stop time> --tokens N|--lost "<reason>" --by coordinator   book the tokens of a run stopped without them, or mark them lost (append-only; a lost run stays uncounted)
  wait --pid N[,M] | --agent NAME [--timeout MIN]   wait for processes or an agent run to end (never pgrep -f)
  cost [--session prev | --days N]   tokens per landing, per role, per model, top tasks (from agent stop --tokens); default: this session
  session start|end               mark a session's start or end (the window of cost and metrics)
  lock acquire|renew|release|verify <name> [--holder A] [--ttl MIN] [--token N] | lock list
  slot <label> --holder A [--wc W] -- <cmd>   run a heavy command inside a bounded slot, in copy W (cargo settings: config cargo.*); in a pool copy only its holder, and the command gets TEAM_WC (the copy's path) and TEAM_HOLDER
  pool claim --holder A [--task T] | pool release <wc> --holder A | pool release --holder A | pool list
                                  claim needs agent start; same holder = same copy, task updated; a new claim gets
                                  only a free copy (no claim, no running agent in it, clean, HEAD pushed and as
                                  released); land/handoff free nothing; agent stop frees the agent's clean copies;
                                  prints disk use and the copy's target/ size, warns at budgets.diskWarnPct (${disk.DISK_DEFAULTS.diskWarnPct}), refused at
                                  budgets.diskStopPct (${disk.DISK_DEFAULTS.diskStopPct}) unless --force --by coordinator (logged). A freed copy's target/ is
                                  removed whole when the disk is at the warn level or it is over budgets.targetMaxGB (${disk.DISK_DEFAULTS.targetMaxGB})
  pool release <wc> --force --by coordinator   free another holder's copy
  pool adopt <wc> --holder A --task T --by coordinator   give a copy to the running agent really working in it
  tier [--wc W] [--base REF] [--task T]  classify a diff by paths (unknown = tier ${'2'})
  handoff <id> --wc W --by A      (W: pool name or path) tier + hand-off check, writes the fixed HANDOFF block; refused while
                                  the area's hand-off queue is full (in review/approved; depth 1 unless maxHandoffQueue), or
                                  the base lacks the area's last landing, or processes live in the copy (cwd or an argument
                                  inside it; not seen: one started with its folder and arguments elsewhere), or the diff
                                  changes scripts/check.sh without scripts/test-check.sh (unless the row's gateSelfTestNa is set and
                                  the change is comment-only);
                                  a diff above the row's tier: exit 7 naming the file
  merge-main <id> --wc W --by A   merge latest main into your branch (the only way: raw git merge/pull in a pool copy is blocked):
                                  W claimed by A for <id>, branch <id>-*, clean tree → fetch → git merge --no-ff, title "[A] <id>: ...";
                                  up to date: exit 0, nothing made; conflict: exit 6, files listed, left for you; never pushes, no lock
  land <id> --wc W --by A         landing lane: lock → fetch → land order (deps landed, else exit 12) → no file changed on
                                  main since the base (else exit 11, changes-requested) → merge latest main (conflict: exit 6,
                                  changes-requested) → gate on merged head → push; scripts/check.sh changed without
                                  scripts/test-check.sh: exit 13 (same gateSelfTestNa rule as handoff)
  patch apply <id> --by coordinator   apply an approved planning-tool patch under the landing lock: newest REVIEW "Result: approved" (not the owner's, after the
                                  BUILD note); the owner's newest EVIDENCE/BUILD block names each file with its full sha256, one line each:
                                  "Patch: tracking/patches/T-NNN.patch sha256 <64 hex>" and "Activation: ..." (quiet when it touches config/**,
                                  tools/lib/store.mjs or tools/lib/run-guard.mjs); then git apply, node --test, commit by path; red = reverted
  nightly run | show | clear "<cause>"   full run on a fresh clone (show: last result, read only); red stops landings
  usage <reading>                 record a usage-budget reading (e.g. 37%)
  status-set running|paused       team run state
  doctor                          stale claims/locks, unpushed work, live-file and disk budgets
  clean [--yes]                   list (or with --yes remove) leftovers in the pool folder
  archive                         move done/old items out of live files (text moves only)
  context [--role R]              bytes (≈tokens) each role reads at start vs budgets.startContextKB
  find <text> [--in live|archive] [--max N] [-- <text>]   capped search; the only way to read archive/ (text -h: after --)
  metrics [--session prev | --days N]   numbers for this session (or per day), one counting method each → research/daily/
  dashboard                       rebuild dashboard.html from the sources`;
C.help = () => console.log(HELP);
// <command> --help | -h: that command's lines only, before anything runs (note --help waited on stdin: T-028 review)
const HELP_FLAGS = ['--help', '-h'];
// Also for note, even with --by and --kind: agents asking for usage wrote 7 stray "--help" notes in a day (T-114,
// reverses the T-071 review). Anything after -- is never help.
const helpAsked = (c, own) => own.some((a) => HELP_FLAGS.includes(a));
// note --help with a body or --stdin: help, and say on stderr that nothing was written (never a silent drop; T-114)
function noteHelpLoses(rest, own) {
  const { pos, opt } = parse(own.filter((a) => !HELP_FLAGS.includes(a)));
  const lost = [];
  if (pos.length > 1 || rest.length > own.length + 1) lost.push('the text');
  if (opt.stdin) lost.push('stdin was not read');
  return lost;
}
// A word that is a flag: -h, --help, --wc=wc-1. A note whose body is only such words is a mistyped command (T-114).
const FLAG_WORD = /^--?[A-Za-z][\w-]*(=\S*)?$/;
const flagsOnly = (text) => { const w = text.split(/\s+/).filter(Boolean); return w.some((x) => FLAG_WORD.test(x)) && w.every((x) => x === '--' || FLAG_WORD.test(x)); };
const helpFor = (c) => { const own = HELP.split('\n').filter((l) => l.startsWith(`  ${c} `)); return own.length ? `team ${c}\n${own.join('\n')}` : HELP; };

C.status = () => {
  const s = store.read(); const ts = loadTasks();
  const by = (st) => ts.filter((t) => t.status === st);
  const counts = STATUSES.map((st) => [st, by(st).length]).filter(([, n]) => n).map(([st, n]) => `${st} ${n}`).join(' · ');
  const ids = (arr, f = (t) => t.id) => arr.map(f).join(' ') || '-';
  const out = [];
  out.push(`TEAM ${s.status} · rev ${s.rev} · main ${s.main.sha?.slice(0, 8) || '?'} · nightly ${s.nightly.state}${s.nightly.cause ? ` (${s.nightly.cause})` : ''} · usage ${s.usage ? `${s.usage.reading} @${stamp(s.usage.at)}` : '?'}`);
  const ag = Object.entries(s.agents);
  out.push(`Agents (${ag.length}): ${ag.map(([n, a]) => `${n}/${a.role} ${a.task || ''} ${a.wc || ''} ${ago(a.since)}`).join(' | ') || '-'}`);
  const lk = Object.entries(s.locks).map(([n, l]) => `${n}=${l.holder}${l.expiresAt < Date.now() ? ' EXPIRED' : ` (${left(l.expiresAt)})`}`);
  out.push(`Locks: ${lk.join(' | ') || '-'}`);
  const sl = liveSlots(s); const wt = s.waiters.filter((w) => !holderGone(w) && w.seen > Date.now() - 120_000);
  out.push(`Slots ${sl.length}/${cfg.heavySlots}${sl.length ? ` (${sl.map((x) => `${x.holder}:${x.id.split(':')[1] || ''}`).join(' ')})` : ''} · waiting ${wt.length}`);
  out.push(`Queues: review ${ids(by('in-review'), (t) => `${t.id}→${t.reviewer}`)} | approved ${ids(by('approved'))} | merged→QA ${ids(by('merged'))} | QA-passed→accept ${ids(by('qa-passed'))}`);
  out.push(`Tasks: ${counts || 'none'}`);
  const od = fs.existsSync(P('tracking', 'owner-decisions.md')) ? [...fs.readFileSync(P('tracking', 'owner-decisions.md'), 'utf8').matchAll(/^## (OD-\d+)[^\n]*\n(?:(?!## )[\s\S])*?Status: open/gm)].map((m) => m[1]) : [];
  out.push(`Waiting for owner: ${od.join(' ') || '-'}`);
  out.push(diskLine(poolUsage()).replace(/^d/, 'D'));
  // live processes per copy (D-098 item 4): a copy with a shell or build still running is not ready to hand off
  let unchecked = false;
  for (const c of cfg.pool.copies.filter((x) => fs.existsSync(wcPath(x)))) {
    const l = liveInCopy(wcPath(c)); if (l === null) { unchecked = true; break; }
    if (l.length) out.push(`  ${c}: ${l.length} live (pid ${l.map((x) => x.pid).join(', ')})`);
  }
  if (unchecked) out.push('  live processes: not checked (no /proc)');
  console.log(out.join('\n'));
};

C['status-set'] = ({ pos }) => { const v = pos[0]; if (!['running', 'paused'].includes(v)) die('running|paused'); store.transact((s) => { s.status = v; }); console.log(`team ${v}`); };

// task add (X-29, T-322, OD-032): the tier follows from the paths. With --files (the product paths the design names;
// a glob is classified as written) only those files are classified; without, the area's paths. Neither = nothing to
// compute (--tier, else 1). --files naming no path is refused. A --tier below the computed one is refused naming a
// path that sets it, so a row is not created under its tier. The safety net is the diff: hand-off and land refuse a
// diff above the row's tier (D-101 item 5).
function addTier(opt) {
  if (opt.tier !== undefined && !/^[0-2]$/.test(String(opt.tier))) die('--tier 0|1|2');
  const named = opt.files === undefined ? [] : String(opt.files === true ? '' : opt.files).split(',').map((f) => f.trim()).filter(Boolean);
  if (opt.files !== undefined && !named.length) die('--files names no path (give the paths the design names, comma-separated, or leave --files out); nothing written');
  const areaPaths = areaByName(opt.area)?.paths || [];
  const files = named.length ? named : areaPaths;
  const cls = files.length ? classify(files) : null;
  if (opt.tier === undefined) return cls ? cls.tier : 1;
  const tier = Number(opt.tier);
  if (cls && tier < cls.tier) {
    const why = cls.per.find((x) => x.tier === cls.tier);
    die(`--tier ${tier} is below the computed tier ${cls.tier}: ${why.file} is tier ${cls.tier}${why.unknown ? ' (unknown path = tier 2)' : ''} (config/tiers.json; ${named.length ? '--files' : `area ${opt.area}`}). Tiers are raised, never lowered: drop --tier or name the files the design touches with --files; nothing written`);
  }
  return tier;
}

C.task = ({ pos, opt }) => {
  const sub = pos.shift();
  if (sub === 'add') {
    if (!opt.title) die('--title required');
    const t = store.exclusive(() => {
      const ts = loadTasks(); const all = [...ts, ...readJsonl(P('archive', 'tasks.jsonl'))];
      const n = all.reduce((m, x) => Math.max(m, Number(x.id.slice(2))), 0) + 1;
      const t = { id: `T-${String(n).padStart(3, '0')}`, title: opt.title, story: opt.story || '', kind: opt.kind || 'product',
        tier: addTier(opt), path: opt.path || 'full', owner: opt.owner || '', reviewer: opt.reviewer || '', tester: opt.tester || '',
        criteria: opt.criteria || '', deps: opt.deps ? String(opt.deps).split(',').map((d) => normId(d.trim())).join(',') : '', design: opt.design || '', area: opt.area || '',
        status: 'to-do', created: stamp(), updated: stamp() };
      if (!['product', 'improvement'].includes(t.kind)) die('--kind product|improvement');
      if (t.area && !areaByName(t.area)) die(`unknown area "${t.area}"; areas: ${AREAS.map((a) => a.name).join(', ')}`);
      if (!t.area && t.kind === 'product' && AREAS.length) die('product tasks need --area (one area per task; split cross-area work, see `team areas`)');
      for (const k of PEOPLE) if (t[k] === true) die(`--${k} needs a name; nothing written`);
      let line = null;
      if (e2eDefault(t, opt.tester)) { // D-101 item 1: the stored field is the one mechanism; written like a hand waiver
        const basis = waiverBasis(E2E_WAIVER);
        if (!basis.length) die(`an E2E row (area ${t.area}, tier ${t.tier} full) is written tests=${E2E_WAIVER}, but the OD-031 entry (tracking/ or archive/owner-decisions.md) holding the literal "${E2E_WAIVER}" is not found: name a tester (--tester devK) or restore the entry; nothing written`);
        t.tests = E2E_WAIVER; line = basis[0].slice(0, BASIS_NOTE_CHARS);
      }
      const people = peopleProblem(t, { all: true }); if (people) die(people);
      if (line !== null) { appendNote(t.id, 'coordinator', 'waiver', waiverNoteText(E2E_WAIVER, line)); appendLog('waivers', waiverLogRow(t.id, E2E_WAIVER, 'coordinator', line)); }
      ts.push(t); saveTasks(ts); return t;
    });
    console.log(fmtTask(t)); if (t.tests) console.log(`tests=${t.tests}: E2E row, no tester (OD-031); an approving review needs a "Mutation:" line`);
  } else if (sub === 'set') {
    const id = pos.shift(); const f = Object.fromEntries(pos.map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
    if (f.status === 'approved' && !opt.by) die('status=approved needs --by <who approves> (never the author)');
    if ('paths' in f) {
      if (opt.by !== 'coordinator') die('paths= (extra files outside the area) is set only by the coordinator: --by coordinator');
      const ps = areasLib.extraPaths(f.paths); const bad = ps.map(areasLib.badExtraPath).filter(Boolean);
      // a folder name passed the name check and then never matched, since a diff lists files only (T-028 review)
      if (!/^[a-z]+:\/\/|^git@/.test(cfg.remote)) for (const p of ps) {
        const kind = tryGit(['--git-dir', remoteUrl(), 'cat-file', '-t', `${cfg.mainBranch}:${p}`], ROOT);
        if (kind.ok && kind.out === 'tree') bad.push(`${p}: a folder in the product, not a file (list its files)`);
      }
      if (bad.length) die(bad.join('; '));
      f.paths = ps.join(',');
    }
    let coWhy = null;
    if ('coauthors' in f) { // D-101 item 2: a name leaves the list only by the coordinator, with the reason, logged
      if (opt.by !== 'coordinator') die('coauthors= is set only by the coordinator: --by coordinator --why "<text>"; nothing written');
      coWhy = typeof opt.why === 'string' ? opt.why.trim() : '';
      if (!coWhy) die('coauthors= needs --why "<text>" (e.g. assigned but never built); nothing written');
      const bad = listOf(f.coauthors).filter((n) => !knownAgent(n)); if (bad.length) die(`coauthors=: ${bad.join(', ')} not a configured agent (${scratch.names(cfg).join(', ')}); nothing written`);
    }
    if (GATE_NA_FIELD in f) { // D-098 A1: nobody waives their own row; a blank reason is not a reason
      if (opt.by !== 'coordinator') die(`${GATE_NA_FIELD}= (gate self-test not applicable: a pure comment change of ${GATE_CHECK}) is set or cleared only by the coordinator: ${gateNaSet(normId(id))}; nothing written`);
      const raw = f[GATE_NA_FIELD]; f[GATE_NA_FIELD] = raw.trim();
      if (raw !== '' && !f[GATE_NA_FIELD]) die(`${GATE_NA_FIELD}= needs a reason (empty to clear: ${GATE_NA_FIELD}=); nothing written`);
    }
    if ('tester' in f && opt.by !== 'coordinator') die('tester= (who writes the tests first of a tier 2 row, D-085) is set only by the coordinator: --by coordinator');
    let basis = null;
    if ('tests' in f) { // the tests-first waiver (D-074 R3, D-091 a): coordinator only, naming a decision with its basis, logged
      if (opt.by !== 'coordinator') die('tests= (a waiver of the tier 2 tests-first rule) is set only by the coordinator: --by coordinator');
      const refuse = (why) => { appendLog('waivers', { task: normId(id), tests: f.tests, by: opt.by, refused: true, why }); die(why); };
      if (!TESTS_WAIVER.test(f.tests)) refuse(`tests=${f.tests}: the only values are waived:D-NNN or waived:OD-NNN (the decision that waives tests first); to remove a waiver: team waiver clear ${normId(id)} --by coordinator --why "<text>"; nothing written`);
      const lines_ = waiverBasis(f.tests); const id_ = f.tests.slice('waived:'.length);
      if (!lines_.length) refuse(`tests=${f.tests}: no basis: ${id_.startsWith('OD') ? `the ${id_} entry of tracking/owner-decisions.md` : `tracking/approvals/${id_}.md`} does not hold the literal "${f.tests}" (the decision writes it for this row; D-091); nothing written`);
      basis = lines_;
    }
    const cur = getTask(id);
    // area-less rows never pass hand-off, so the rule sits here: every move into in-review or later, judged on the
    // stricter of the row's and the command's path and tier (a path=light or tier=1 alongside does not lower it; T-275)
    if (cur && !cur.area && REVIEW_OR_LATER.includes(f.status) && f.status !== cur.status) {
      const tier = Math.max(Number(cur.tier ?? 0), Number(f.tier ?? 0));
      const next = { ...cur, ...f, tier, path: [cur.path, f.path].includes('full') ? 'full' : f.path ?? cur.path };
      const why = testsProblem(next, tier, `status=${f.status}`); if (why) die(why);
    }
    if (opt.by) f.by = opt.by;
    const was = coWhy === null ? null : listOf(getTask(id)?.coauthors);
    console.log(fmtTask(setTask(id, f)));
    if (coWhy !== null) { const now = listOf(getTask(id)?.coauthors); appendLog('coauthors', { task: normId(id), by: opt.by, was, now, why: coWhy }); console.log(`co-authors: ${now.join(', ') || '(none)'} (was ${was.join(', ') || 'none'}; logged)`); }
    if ('tests' in f) {
      const line = basis[0].slice(0, BASIS_NOTE_CHARS);
      console.log(`basis (${basis.length} line${basis.length > 1 ? 's' : ''}):\n${basis.map((l) => `  ${l}`).join('\n')}`);
      appendLog('waivers', waiverLogRow(id, f.tests, opt.by, line));
      appendNote(id, opt.by, 'waiver', waiverNoteText(f.tests, line));
    }
  } else if (sub === 'show') {
    const t = getTask(pos[0]); if (!t) die(`no task ${pos[0]}`);
    console.log(fmtTask(t)); if (t.tester) console.log(`tester: ${t.tester}`); if (listOf(t.coauthors).length) console.log(`co-authors: ${listOf(t.coauthors).join(', ')} (earlier owners: they neither review nor land it)`); if (t.criteria) console.log(`criteria: ${t.criteria}`); if (t.story) console.log(`story: ${t.story}`); if (t.deps) console.log(`deps: ${t.deps}`); if (t.design) console.log(`design: ${t.design}`); if (t.area) console.log(areaCard(t.area)); if (gateNa(t)) console.log(`gate self-test not applicable (coordinator): ${gateNa(t)}`); if (t.paths) console.log(`extra files (coordinator): ${areasLib.extraPaths(t.paths).join(' ')}`);
    const cards = cardsLib.forTask(t, ruleCards()); if (cards.length) console.log(`read before work: ${cards.map((c) => `${c.file}${c.why ? ` (${c.why})` : ''}`).join(' · ')}`);
    console.log('---'); console.log(tailNotes(t.id, Number(opt.notes || 3)));
  } else die('task add|set|show');
};

// team waiver clear T --by coordinator --why "<text>" (D-091 a): removes a tests-first waiver that has not been used yet.
// Past to-do the row needs a tester (on the row or --tester here), or oldRow would read it as a pre-rule row and the
// cleared row would escape D-085; checked pairwise and written in one exclusive section, as task set does.
C.waiver = ({ pos, opt }) => {
  const sub = pos.shift(); if (sub !== 'clear') die('waiver clear <id> --by coordinator --why "<text>" [--tester devK]');
  const id = normId(pos[0]);
  if (opt.by !== 'coordinator') die('waiver clear is the coordinator\'s: --by coordinator; nothing written');
  const why = typeof opt.why === 'string' ? opt.why.trim() : '';
  if (!why) die('waiver clear needs --why "<text>" (why the waiver goes); nothing written');
  if (opt.tester === true) die('--tester needs a name; nothing written');
  const tester = opt.tester === undefined ? undefined : String(opt.tester);
  const done = store.exclusive(() => {
    const ts = loadTasks(); const t = ts.find((x) => x.id === id); if (!t) die(`no live task ${id}`);
    if (!t.tests) die(`${id} has no waiver to clear; nothing written`);
    if (!WAIVER_OPEN.includes(t.status)) die(`${id} is ${t.status}: the waiver has been used (in-review or later), it is not cleared; escalate (tracking/escalations.md); nothing written`);
    if (tester !== undefined) {
      if (!knownAgent(tester)) die(`--tester "${tester}" is not a configured agent (${scratch.names(cfg).join(', ')}); nothing written`);
      for (const k of ['owner', 'reviewer']) if (sameAgent(tester, t[k])) die(`--tester "${tester}" is the row's ${k}: owner, reviewer and tester are three different agents (D-085); nothing written`);
    }
    const next = { ...t, ...(tester !== undefined ? { tester: tester.trim() } : {}) }; delete next.tests;
    if (t.status !== 'to-do' && !String(next.tester ?? '').trim()) die(`${id} is ${t.status} with no tester: clearing the waiver needs the tester who writes the tests first: --tester devK (D-091); nothing written`);
    const people = peopleProblem(next, { start: t.status !== 'to-do' }); if (people) die(people);
    const was = t.tests; Object.assign(t, next, { updated: stamp() }); delete t.tests;
    saveTasks(ts); return { t, was };
  });
  appendLog('waivers', { task: id, clear: true, was: done.was, why, by: opt.by, ...(tester !== undefined ? { tester: done.t.tester } : {}) });
  appendNote(id, opt.by, 'waiver', `waiver cleared (was tests=${done.was}): ${why}${tester !== undefined ? `\ntester: ${done.t.tester}` : ''}\nTests first now apply (D-074 R3, D-085, D-091).`);
  console.log(fmtTask(done.t));
};

C.tasks = ({ opt }) => {
  const ts = loadTasks().filter((t) => (!opt.status || t.status === opt.status) && (!opt.owner || t.owner === opt.owner));
  ts.forEach((t) => console.log(fmtTask(t))); if (!ts.length) console.log('(none)');
};

// Status follows the evidence, so no coordinator turn is needed between hand-off, review, landing, QA and acceptance.
// Only the row's reviewer can approve; QA and acceptance verdicts come from the first line of the note.
const VERDICT_KINDS = ['review', 'qa', 'acceptance'];
// D-101 item 3 (R8): what a changes-requested row waits for, named where a reviewer or lander meets it
const changesRequestedNext = (t) => `${t.id} is changes-requested: the author (${t.owner || '?'}) hands off again (\`team handoff ${t.id} --wc <copy> --by ${t.owner || '<owner>'}\`), also after a reviewer fix (never both, §7)`;
function statusFromNote(t, by, kind, text) {
  const first = text.trim().split('\n')[0].trim().toLowerCase(); const k = kind.toLowerCase();
  if (k === 'review') {
    if (sameAgent(by, t.owner)) die('nobody reviews their own task');
    if (coauthorOf(t, by)) die(`nobody reviews their own task: ${builtPart(t, by)}; nothing written`);
    const m = /^result:\s*(approved|changes-requested)\b/.exec(first); if (!m) die('a review note starts with "Result: approved" or "Result: changes-requested"');
    if (m[1] === 'approved') { const why = mutationProblem(t, text); if (why) die(why); }
    if (t.status === 'changes-requested' && m[1] === 'approved') { console.log(`status unchanged: ${changesRequestedNext(t)}`); return null; }
    if (t.status !== 'in-review') return null;
    if (by !== t.reviewer) { console.log(`status unchanged: ${by} is not the assigned reviewer (${t.reviewer || 'none'})`); return null; }
    return m[1];
  }
  const v = first.replace(/^result:\s*/, ''); // "PASS" and "Result: PASS" alike (a manual status set each time otherwise)
  if (k === 'qa' && t.status === 'merged') return /^pass\b/.test(v) ? 'qa-passed' : /^fail\b/.test(v) ? 'qa-failed' : null;
  if (k === 'acceptance' && t.status === 'qa-passed') return /^(accepted|pass)\b/.test(v) ? 'accepted' : null;
  return null;
}
C.note = ({ pos, opt }) => {
  const id = pos.shift();
  const unknown = Object.keys(opt).filter((k) => !['by', 'kind', 'stdin', '_rest'].includes(k));
  if (unknown.length) die(`note: unknown flag ${unknown.map((k) => `--${k}`).join(' ')} (note <id> --by A --kind K "text" | --stdin)`);
  if (!opt.by || opt.by === true || !opt.kind || opt.kind === true) die('--by and --kind required');
  // the header is "### <stamp> · <by> · <KIND>": a space, separator or line break in either would forge another header
  for (const [k, v] of [['by', opt.by], ['kind', opt.kind]]) if (!NOTE_WORD.test(String(v))) die(`note: --${k} ${JSON.stringify(String(v))} must be one word (letters, digits, - or _); nothing written`);
  // stdin only when asked: an agent's shell may keep stdin open, and the note then waited forever (retro)
  const text = pos.join(' ') || (opt._rest || []).join(' ') || (opt.stdin === true ? fs.readFileSync(0, 'utf8') : '');
  if (!text.trim()) die('note: empty body (give the text, or --stdin to read it)');
  if (flagsOnly(text)) die(`note: the body is only flags (${text.trim().split(/\s+/).slice(0, 4).join(' ')}); nothing written. Usage: team note --help`);
  // "Result: approved --help" must never count as a verdict (T-114); other flags (cargo test -p x) stay allowed
  const verdict = text.trim().split('\n')[0];
  if (VERDICT_KINDS.includes(String(opt.kind).toLowerCase()) && verdict.split(/\s+/).some((w) => HELP_FLAGS.includes(w))) {
    die(`note: the verdict line "${verdict.trim()}" carries ${HELP_FLAGS.join('/')}; nothing written. Write the verdict without it`);
  }
  // the writer is a configured agent (after the text checks, whose messages stay first; before any status rule)
  if (!knownAgent(opt.by)) die(`note: --by ${opt.by} is not a configured agent (${scratch.names(cfg).join(', ')}); nothing written`);
  const t = loadTasks().find((x) => x.id === normId(id)); const next = t ? statusFromNote(t, opt.by, opt.kind, text) : null;
  appendNote(id, opt.by, opt.kind, text); console.log(`noted ${normId(id)} ${opt.kind}`);
  // a tests note that does not count yet says so now, with the accepted form, not at the hand-off (T-479, X-45)
  if (t && String(opt.kind).toUpperCase() === 'TESTS') {
    const why = testsProblem(t, Number(t.tier ?? 0), 'the claim and the hand-off');
    if (why) console.log(`warning: written, but ${normId(id)} still has no TESTS block that counts:\n${why}`);
  }
  if (next) console.log(fmtTask(setTask(id, { status: next })));
};

C.agent = ({ pos, opt }) => {
  const sub = pos.shift(); const name = pos.shift();
  if (sub === 'start' && opt.wc && READ_ONLY_ROLES.includes(opt.role)) die(`${opt.role} is a read-only role: no working copy (read with git show origin/main:<path>)`);
  if (sub === 'start') {
    if (!name) die('agent start <name> --role R --task T [--wc W] [--model M]');
    // no restart over an open or unbooked run (D-085 item 3): the run would be lost from cost; exit 2, store untouched
    const unbooked = lastRunUnbooked(name); if (unbooked) die(unbooked, 2);
    // a restarted agent that still holds a copy (paused work) works in it again
    store.transact((s) => {
      const open = s.agents[name]; // die() throws inside the transaction: nothing is written
      if (open) die(`${name}: run open since ${new Date(open.since).toISOString()} on ${open.task || '-'}: agent stop ${name} --tokens N first (a restart over it loses the run; D-085)`, 2); const held = Object.keys(s.claims).find((c) => s.claims[c].holder === name); s.agents[name] = { role: opt.role || 'developer', task: opt.task ? normId(opt.task) : '', wc: opt.wc && opt.wc !== true ? String(opt.wc) : held || '', model: opt.model || '', since: Date.now() }; });
  } else if (sub === 'stop') {
    // tokens are required: cost per landing was blind for runs stopped without them (decisions: --tokens on every stop)
    const raw = opt.tokens === true || opt.tokens === undefined ? '' : String(opt.tokens).replace(/[,_]/g, '');
    if (!/^[1-9]\d*$/.test(raw) && raw !== 'unknown') die('agent stop <name> --tokens N (the run\'s token count, above 0; "unknown" only when none was reported)');
    // its safe copies are freed (HEAD recorded); a copy with work in it keeps its claim, so paused work is never handed out.
    // A safe copy whose task waits for this agent to land it (in-review/approved, it reviews) is kept until the claim
    // TTL (D-074 R2), so the landing finds its copy.
    const tasks = new Map(loadTasks().map((t) => [t.id, t]));
    const { a, freed, kept } = txn((s) => {
      const a = s.agents[name]; const freed = []; const kept = [];
      for (const c of Object.keys(s.claims).filter((x) => s.claims[x].holder === name)) {
        const cl = s.claims[c]; const t = treeState(wcPath(c));
        if (!t.safe) { kept.push({ wc: c, reason: t.reasons.join('; '), work: true }); continue; }
        const task = tasks.get(cl.task);
        if (task && ['in-review', 'approved'].includes(task.status) && task.reviewer === name && cl.expiresAt > Date.now()) {
          cl.pending = 'landing'; kept.push({ wc: c, reason: `landing pending (${task.id} ${task.status}, ${name} reviews it) until ${new Date(cl.expiresAt).toISOString().slice(0, 16)}Z` });
        } else freed.push(releaseCopy(s, c));
      }
      delete s.agents[name]; return { a, freed, kept };
    });
    freed.forEach((r) => { claimLog('release', { ...r, by: 'agent stop' }); console.log(`freed ${r.wc} (${name})${r.head ? ` at ${r.head.slice(0, 10)}` : ''}`); clearTargetIfShort(r.wc); });
    kept.forEach((k) => console.log(`kept ${k.wc} for ${name}: ${k.reason} (${k.work ? `paused work is not handed out; commit and push it, then pool release ${k.wc} --holder ${name}` : `not handed out; free it with pool release ${k.wc} --holder ${name}`})`));
    if (a) appendLog('agents', { name, role: a.role, task: a.task, model: a.model, ms: Date.now() - a.since, tokens: raw === 'unknown' ? undefined : Number(raw) });
    if (raw === 'unknown') { const c = uncounted(daysWindow(7)); console.error(`warning: run logged without a token count (${c.without}/${c.runs} runs in 7 days = ${c.pct}%; target ≤5%)`); }
  } else if (sub === 'book') return bookRun(name, opt);
  else if (sub !== 'list') die('agent start|stop|book|list');
  console.log(JSON.stringify(store.read().agents, null, 1));
};

C.lock = ({ pos, opt }) => {
  const sub = pos.shift(); const name = pos.shift(); const ttl = Number(opt.ttl || cfg.lockTtlMin[name] || cfg.lockTtlMin.area) * MIN;
  if (sub === 'list') return console.log(JSON.stringify(store.read().locks, null, 1));
  if (sub === 'acquire') {
    if (!opt.holder) die('--holder required');
    const order = cfg.lockOrder; const held = Object.entries(store.read().locks).filter(([, l]) => l.holder === opt.holder && l.expiresAt > Date.now()).map(([n]) => n);
    const rank = (n) => { const i = order.indexOf(n.split(':')[0]); return i < 0 ? order.length : i; };
    const bad = held.find((h) => rank(h) > rank(name));
    if (bad) die(`lock order: you hold "${bad}", which is below "${name}". Release it first (order: ${order.join(' > ')})`);
    const tok = store.acquireLock(name, opt.holder, ttl);
    if (!tok) { const l = store.read().locks[name]; die(`held by ${l.holder} (${left(l.expiresAt)})`, 3); }
    console.log(tok);
  } else if (sub === 'renew') console.log(store.renewLock(name, Number(opt.token), ttl) ? 'renewed' : die('not your lease', 3));
  else if (sub === 'release') console.log(store.releaseLock(name, opt.token ? Number(opt.token) : undefined) ? 'released' : 'not held');
  else if (sub === 'verify') process.exit(store.verifyLock(name, Number(opt.token)) ? 0 : 1);
  else die('lock acquire|renew|release|verify|list');
};

C.slot = ({ pos, opt }) => {
  const cmd = cargo.shellJoin(opt._rest || []); if (!cmd || !opt.holder) die('slot <label> --holder A -- <cmd>');
  const cwd = opt.wc && opt.wc !== true ? resolveWc(opt.wc) : process.cwd();
  if (!fs.existsSync(cwd)) die(`slot: no working copy at ${cwd}`);
  // in a pool copy (cwd or --wc, by real path): only its holder runs there, and the command gets the copy's path
  // (TEAM_WC, TEAM_HOLDER) so scratch scripts never name a copy (D-085 item 4a). Outside the pool: unchanged.
  const c = poolNameOf(cwd); let env;
  if (c) {
    let s; try { s = store.read(); } catch (e) { die(`slot: the store cannot be read (${e.message}): ${c}'s claim is unknown, nothing run`); }
    const cl = s.claims[c];
    if (!cl) die(`slot: ${c} is not claimed: team pool claim --holder ${opt.holder} --task T first; nothing run`);
    if (!sameAgent(cl.holder, opt.holder)) die(`slot: ${c} is held by ${cl.holder}${cl.task ? ` (${cl.task})` : ''}, not ${opt.holder}: run in your own copy; nothing run`);
    env = { TEAM_WC: realOr(wcPath(c)), TEAM_HOLDER: opt.holder };
  }
  const r = withSlot(opt.holder, 0, pos[0] || 'heavy', () => runCmd(cmd, { cwd, stdio: 'inherit', env }));
  process.exit(r.status ?? 1);
};

C.pool = ({ pos, opt }) => {
  const sub = pos.shift();
  if (sub === 'list') { const s = store.read(); cfg.pool.copies.forEach((c) => console.log(`${c}: ${stateLine(c, copyState(c, s))}${fs.existsSync(wcPath(c)) ? '' : ' (not cloned)'}`)); return; }
  if (sub === 'release') { // pool release <wc> --holder A | --holder A (every copy A holds); "released undefined" before
    const wc = pos[0]; const who = opt.holder === true ? '' : opt.holder || '';
    if (!wc && !who) die('pool release <wc> --holder A | pool release --holder A | pool release <wc> --force --by coordinator');
    if (wc && !cfg.pool.copies.includes(wc)) die(`no copy "${wc}" (pool: ${cfg.pool.copies.join(', ')})`);
    // a bare <wc> freed anyone's copy (T-071 review): only its holder, or the coordinator on purpose
    if (opt.force && opt.by !== 'coordinator') die('pool release --force is for the coordinator only: --force --by coordinator');
    const force = !!opt.force;
    const out = txn((s) => {
      if (wc && s.claims[wc] && who && s.claims[wc].holder !== who) return `${wc} is held by ${s.claims[wc].holder}, not ${who}`;
      if (wc && s.claims[wc] && !who && !force) return `${wc} is held by ${s.claims[wc].holder}: pool release ${wc} --holder ${s.claims[wc].holder} (or --force --by coordinator)`;
      const names = wc ? [wc].filter((c) => s.claims[c]) : Object.keys(s.claims).filter((c) => s.claims[c].holder === who);
      return names.map((c) => releaseCopy(s, c)); // every release records the copy's HEAD
    });
    if (typeof out === 'string') { claimLog('refuse', { wc, by: who || opt.by || '', cmd: 'release', reason: out }); die(out); }
    if (!out.length) { if (wc) return console.log(`${wc} was not claimed`); die(`${who} holds no copy`); }
    out.forEach((r) => claimLog('release', { ...r, by: force ? 'coordinator' : who }));
    console.log(out.map((r) => `released ${r.wc} (${r.holder})`).join('\n'));
    return out.forEach((r) => clearTargetIfShort(r.wc)); // after the claim is freed, outside the store transaction (D-098 item 2)
  }
  if (sub === 'adopt') { // repair: give a blocked or wrongly held copy to the running agent really working in it (D-041)
    const wc = pos[0];
    if (opt.by !== 'coordinator') die('pool adopt <wc> --holder A --task T --by coordinator (coordinator only)');
    if (!wc || !cfg.pool.copies.includes(wc)) die(`pool adopt <wc>: no copy "${wc || ''}" (pool: ${cfg.pool.copies.join(', ')})`);
    if (!opt.holder || opt.holder === true) die('pool adopt <wc> --holder A --task T --by coordinator');
    const r = store.transact((s) => {
      if (!s.agents[opt.holder]) return { err: `${opt.holder} has no running agent: only a running agent adopts a copy (team agent start ${opt.holder} ...)` };
      const prev = s.claims[wc]?.holder || ''; const also = Object.keys(s.claims).filter((c) => c !== wc && s.claims[c].holder === opt.holder);
      s.claims[wc] = { holder: opt.holder, task: opt.task && opt.task !== true ? normId(opt.task) : s.agents[opt.holder].task || '', since: Date.now(), expiresAt: Date.now() + cfg.lockTtlMin.claim * MIN, adopted: true };
      s.agents[opt.holder].wc = wc; return { prev, also, task: s.claims[wc].task };
    });
    if (r.err) die(r.err);
    claimLog('adopt', { wc, holder: opt.holder, task: r.task, prev: r.prev, by: 'coordinator' });
    console.log(`adopted ${wc} → ${opt.holder} ${r.task}${r.prev && r.prev !== opt.holder ? ` (was ${r.prev})` : ''}`);
    r.also.forEach((c) => console.log(`note: ${opt.holder} also holds ${c}; release it if nobody works in it (pool release ${c} --holder ${opt.holder})`));
    return;
  }
  if (sub !== 'claim') die('pool claim|release|adopt|list');
  if (!opt.holder || opt.holder === true) die('--holder required');
  // the read-only role check stays before the running-agent check: a read-only role never gets a copy
  if (readOnly(opt.holder)) die(`${opt.holder} runs a read-only role: no working copy (read with git show origin/main:<path>)`);
  const task = opt.task && opt.task !== true ? normId(opt.task) : '';
  // the early message of the tests-first rule: the owner of a tier 2 full task gets no copy for it before its TESTS
  const tk = task && getTask(task); const mine = tk && sameAgent(tk.owner, opt.holder);
  const people = mine && !oldRow(tk) && peopleProblem(tk, { start: true }); if (people) die(people); // D-085 item 2c
  const early = mine && testsProblem(tk, Number(tk.tier ?? 0), 'claiming a copy');
  if (early) die(early);
  // D-098 item 1: no claim at diskStopPct (a full disk lost runs mid-hand-off, 2026-12-08); unknown use never refuses
  if (opt.force && opt.by !== 'coordinator') die('pool claim --force is for the coordinator only: --force --by coordinator');
  const forced = !!opt.force; const u = poolUsage();
  if (diskAt(u, DISK.stop) && !forced) {
    const why = `disk ${disk.fmtPct(u.usedPct)} used >= ${DISK.stop}% (budgets.diskStopPct): no claim. Clear the target/ of an idle copy first (largest: ${idleList(idleTargets(store.read()))}), or the coordinator claims anyway with --force --by coordinator`;
    claimLog('refuse', { by: opt.holder, cmd: 'claim', task, reason: why }); die(why, 3);
  }
  // every check runs inside the store transaction: no gap between check and take (D-041)
  const r = txn((s) => {
    if (!s.agents[opt.holder]) return { err: `${opt.holder} has no running agent: run "team agent start ${opt.holder} --role developer --task T" before pool claim` };
    // its own copy: the copy claimed for this task (its own work, no tree check); else the copy the agent works in,
    // re-tagged for the new task when its tree is safe (D-074 R2: work waiting in it keeps its claim and task, and the
    // new task gets a free copy)
    const mineAll = Object.keys(s.claims).filter((c) => s.claims[c].holder === opt.holder);
    const own = (c) => { delete s.claims[c].pending; s.agents[opt.holder].wc = c; };
    const same = task && mineAll.find((c) => s.claims[c].task === task);
    if (same) { own(same); return { got: same, update: null, skipped: [] }; }
    const mine = mineAll.find((c) => sameCopy(s.agents[opt.holder].wc, c)) || mineAll[0];
    let keep = null;
    if (mine) {
      const was = s.claims[mine].task || '';
      // a copy kept for a pending landing (agent stop) keeps its task: the restarted reviewer's other work goes elsewhere
      const pendingLanding = task && task !== was && s.claims[mine].pending === 'landing';
      const t = pendingLanding ? { safe: false, reasons: [`landing of ${was} pending`] } : task && task !== was ? treeState(wcPath(mine)) : { safe: true };
      if (t.safe) { if (task) s.claims[mine].task = task; own(mine); return { got: mine, update: task && task !== was ? was : null, skipped: [] }; }
      keep = { wc: mine, task: was, reason: pendingLanding ? t.reasons[0] : `work waiting: ${t.reasons.join('; ')}` };
    }
    const skipped = [];
    for (const c of cfg.pool.copies) {
      const st = copyState(c, s);
      if (st.kind !== 'free') { skipped.push({ wc: c, st }); continue; }
      s.claims[c] = { holder: opt.holder, task, since: Date.now(), expiresAt: Date.now() + cfg.lockTtlMin.claim * MIN, ...(st.head ? { head: st.head } : {}) };
      s.agents[opt.holder].wc = c; return { got: c, ghost: st.ghost, skipped, keep };
    }
    return { got: null, skipped, keep };
  });
  if (r.err) die(r.err);
  const blocked = r.skipped.filter((x) => x.st.kind === 'blocked');
  blocked.forEach((x) => claimLog('refuse', { wc: x.wc, by: opt.holder, cmd: 'claim', reason: x.st.reason }));
  const keepLine = r.keep && `${r.keep.wc}: ${opt.holder} ${r.keep.task} kept (${r.keep.reason})`;
  if (!r.got) die(`no free working copy${r.keep ? ` for ${task}; ${keepLine}` : ''}:\n${r.skipped.map((x) => `  ${x.wc}: ${stateLine(x.wc, x.st)}`).join('\n')}\nraise pool.copies, wait, or recover a blocked copy (commit and push its work; the coordinator may pool adopt it)`, 3);
  blocked.forEach((x) => console.error(`skipped ${x.wc}: blocked: ${x.st.reason}`));
  if (r.keep) console.log(`claims of ${opt.holder}:\n  ${keepLine}\n  ${r.got}: ${opt.holder} ${task} (new; work here now)`);
  if (r.update !== undefined && r.update !== null) claimLog('update', { wc: r.got, holder: opt.holder, task, was: r.update });
  else if (r.update === undefined) claimLog('claim', { wc: r.got, holder: opt.holder, task, ...(r.ghost ? { prev: r.ghost } : {}), ...(forced ? { force: true, by: opt.by, usedPct: u.usedPct } : {}) });
  const got = r.got;
  const dir = wcPath(got);
  if (!fs.existsSync(path.join(dir, '.git'))) { fs.mkdirSync(path.dirname(dir), { recursive: true }); git(['clone', '-q', remoteUrl(), dir], ROOT); }
  git(['config', 'core.hooksPath', '.githooks'], dir); const who = cfg.commitIdentity || {}; git(['config', 'user.name', who.name || `agent ${opt.holder}`], dir); git(['config', 'user.email', who.email || `${opt.holder}@agents.local`], dir);
  git(['fetch', '-q', 'origin'], dir);
  const slot = cfg.pool.dbSlotBase + cfg.pool.copies.indexOf(got);
  if (cfg.commands.install && !fs.existsSync(path.join(dir, '.team-installed'))) console.log(`(run "${cfg.commands.install}" in ${dir} once)`);
  console.log(`wc=${dir}\nTEST_DB_SLOT=${slot}\n(set TEST_DB_SLOT in this copy's env; one database per slot, built from migrations)`);
  console.log(`${diskLine(u)} · ${got} target/ ${disk.fmtBytes(disk.targetSize(dir))}${forced && diskAt(u, DISK.stop) ? ' · claimed with --force (logged)' : ''}`);
  if (diskAt(u, DISK.warn)) console.log(`warning: disk ${disk.fmtPct(u.usedPct)} used >= ${DISK.warn}% (budgets.diskWarnPct): clear the target/ of idle copies (${idleList(idleTargets(store.read()))})`);
};

// A failed diff never prints a tier (D-074 R1): one line naming what is missing, exit 2.
function tierFiles(wc, base) {
  const b = base || `origin/${cfg.mainBranch}`;
  if (!fs.existsSync(wc)) die(`tier: ${wc} does not exist`, 2);
  if (!tryGit(['rev-parse', '--git-dir'], wc).ok) die(`tier: ${wc} is not a git repository`, 2);
  if (!tryGit(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], wc).ok) die(`tier: ${wc} has no commit at HEAD yet (nothing to compare with ${b})`, 2);
  if (!tryGit(['rev-parse', '--verify', '--quiet', `${b}^{commit}`], wc).ok) die(`tier: base ${b} not found in ${wc}: fetch it or pass --base <ref>`, 2);
  const d = tryGit(['diff', '--name-only', `${b}...HEAD`], wc);
  if (!d.ok) die(`tier: git diff ${b}...HEAD failed in ${wc}: ${d.out.trim().split('\n')[0] || 'no detail'}`, 2);
  return d.out.split('\n').filter(Boolean);
}
C.tier = ({ opt }) => {
  const wc = opt.wc ? resolveWc(opt.wc) : process.cwd();
  const r = classify(tierFiles(wc, opt.base));
  const t = opt.task ? getTask(opt.task) : null; const final = Math.max(r.tier, t?.tier ?? 0);
  console.log(`tier ${final} (computed ${r.tier}${t ? `, task ${t.tier}` : ''}) · files ${r.per.length} · areas ${r.areas.join(',') || '-'}${r.userFacing ? ' · user-facing' : ''}${r.critical ? ' · critical' : ''}`);
  r.per.filter((p) => p.tier === r.tier || p.unknown).slice(0, 10).forEach((p) => console.log(`  ${p.tier}${p.unknown ? '?' : ' '} ${p.file}`));
  return final;
};

// hand-off and land work only in a copy the caller holds, or one nobody claims (D-041; another agent's copy was switched)
function refuseOthersCopy(wc, by, cmd, id) {
  const c = poolNameOf(wc); const cl = c && store.read().claims[c];
  if (!cl || cl.holder === by) return;
  claimLog('refuse', { wc: c, by, holder: cl.holder, cmd, task: id });
  die(`${c} is claimed by ${cl.holder}${cl.task ? ` (${cl.task})` : ''}, not ${by}: ${cmd} only in your own copy (team pool claim --holder ${by} --task ${id})`);
}

// ---------------------------------------------------------------- hand-off area rules (D-060 B)
// Rule 1 (D-060 B, D-086 item 2): at most `depth` tasks of an area between hand-off and landing (lib/areas.mjs
// handoffDepth; 1 unless config/areas.json raises it on a deployable). The queue = the area's other tasks in
// in-review/approved plus live hand-off marks of other tasks; it is read and this task's mark `area-handoff:<area>:<task>`
// written in one store transaction, and the mark is held until the status is set or the check fails, so two hand-offs
// for the last place cannot both pass. A live old-shape mark `area-handoff:<area>` counts as one. A dead holder's
// mark lapses (pid gone, or past its lease). Every refusal is a row in the handoffs log (`team metrics` counts them).
const AREA_BUSY = ['in-review', 'approved'];
const handoffMark = (area, task) => `area-handoff:${area}:${task}`;
const liveMark = (l) => l && l.expiresAt > Date.now() && !holderGone(l);
// The queue of an area: { tasks: rows in AREA_BUSY, marks: live marks of tasks not already in tasks }; except = the
// task handing off (its own row and mark never count). One counting method for hand-off and `team areas`.
function areaQueue(area, s, ts, except) {
  const tasks = ts.filter((x) => x.id !== except && x.area === area && AREA_BUSY.includes(x.status));
  const marks = Object.entries(s.locks).filter(([k, l]) => (k === `area-handoff:${area}` || k.startsWith(`area-handoff:${area}:`))
    && liveMark(l) && l.task !== except && !tasks.some((x) => x.id === l.task)).map(([, l]) => l);
  return { tasks, marks, used: tasks.length + new Set(marks.map((l) => l.task)).size };
}
function holdAreaForHandoff(t, by) {
  if (!t?.area) return null;
  const depth = areasLib.handoffDepth(areaByName(t.area));
  const name = handoffMark(t.area, t.id); const ttl = (cfg.slotWaitTimeoutMin + cfg.lockTtlMin.landing) * MIN;
  const got = store.transact((s) => {
    const q = areaQueue(t.area, s, loadTasks(), t.id);
    if (q.used >= depth) return { refused: q };
    const token = ++s.fence;
    s.locks[name] = { holder: by, token, since: Date.now(), expiresAt: Date.now() + ttl, task: t.id, pid: process.pid, host: HOST };
    return { name, token };
  });
  if (!got.refused) return got;
  const q = got.refused;
  appendLog('handoffs', { type: 'area-full', task: t.id, area: t.area, depth, queue: [...q.tasks.map((x) => x.id), ...q.marks.map((l) => l.task)], by });
  const tasks = q.tasks.map((x) => `${x.id} ${x.status} (reviewer ${x.reviewer || '-'})`);
  const marks = q.marks.map((l) => `${l.task} being handed off by ${l.holder} right now (since ${stamp(l.since)})`);
  if (depth === 1 && q.tasks.length) die(`area ${t.area} already has ${tasks.join(', ')}: one task of an area between hand-off and landing. Hand off after it lands; the coordinator frees the area by status`);
  if (depth === 1) die(`area ${t.area}: ${marks.join(', ')}: one task of an area between hand-off and landing`);
  die(`area ${t.area} is full (${q.used}/${depth}): ${[...tasks, ...marks].join(', ')}: at most ${depth} tasks of ${t.area} between hand-off and landing. Hand off after one lands; the coordinator frees a place by status`);
}
// Rule 2: the area's last landing: the newest landing-log row with area and sha; for older rows, the first-parent
// "Land T-NNN:" commit of the area's newest landed task (as metrics counts landings). null = no landing in the area.
function lastAreaLanding(area, wc) {
  const row = readJsonl(path.join(LOGS, 'landings.jsonl')).filter((r) => r.ok && r.area === area && r.sha).at(-1);
  if (row) return { task: row.task, sha: row.sha };
  const t = [...loadTasks(), ...readJsonl(P('archive', 'tasks.jsonl'))].filter((x) => x.area === area && x.landed)
    .sort((a, b) => String(a.landed).localeCompare(String(b.landed))).at(-1);
  if (!t) return null;
  const c = tryGit(['log', '--first-parent', '-n', '1', '--format=%H', `--grep=^Land ${t.id}:`, `origin/${cfg.mainBranch}`], wc);
  if (!c.ok) die(`cannot find the last ${area} landing (${t.id}) on origin/${cfg.mainBranch}: ${c.out.trim()}`);
  if (!c.out) die(`no "Land ${t.id}:" commit on origin/${cfg.mainBranch} for the last ${area} landing, so the base cannot be judged; ask the coordinator`);
  return { task: t.id, sha: c.out };
}
function refuseStaleAreaBase(t, wc) {
  if (!t?.area) return;
  const last = lastAreaLanding(t.area, wc); if (!last) return;
  const r = spawnSync('git', ['merge-base', '--is-ancestor', last.sha, 'HEAD'], { cwd: wc, encoding: 'utf8' });
  if (r.status === 1) die(`your base lacks ${last.task}, the last ${t.area} landing (main @ ${last.sha.slice(0, 10)}): merge main into your branch, then hand off again`);
  if (r.status !== 0) die(`cannot tell whether your base holds ${last.task} (${last.sha.slice(0, 10)}): ${String(r.stderr || '').trim() || 'git merge-base failed'}`);
}

// ---------------------------------------------------------------- gate self-test and live processes (D-098 items 3, 4)
const GATE_CHECK = 'scripts/check.sh'; const GATE_SELF_TEST = 'scripts/test-check.sh';
// D-098 A1: the "not applicable" is the coordinator's decision on the row (field GATE_NA_FIELD, set and cleared only
// through task set --by coordinator), read by handoff (author) and land (reviewer); the old flag is refused.
const GATE_NA_FIELD = 'gateSelfTestNa';
const gateNaSet = (id) => `task set ${id} ${GATE_NA_FIELD}="<reason>" --by coordinator`;
/** The row's reason, or '' (absent or blank never counts). */
const gateNa = (t) => String(t?.[GATE_NA_FIELD] ?? '').trim();
/** The removed --gate-self-test-na flag: refused for everyone, naming the row field. */
function refuseGateNaFlag(opt, cmd, id) {
  if (opt['gate-self-test-na'] === undefined) return;
  die(`${cmd} --gate-self-test-na is removed (D-098 A1): the not-applicable is a field on the row, ${GATE_NA_FIELD}, which only the coordinator sets before the hand-off (${gateNaSet(id)}); ${cmd} reads it. Nothing done`);
}
/** Allow-list: every added and removed line of check.sh in the diff of `range` is blank or a # comment after leading
 *  whitespace; line 1 (the shebang) never counts as a comment; anything but text hunks (mode, binary) is refused.
 *  Returns null when comment-only, else what is not. */
function gateCommentOnlyProblem(wc, range) {
  const d = tryGit(['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', range, '--', GATE_CHECK], wc);
  if (!d.ok) return `cannot read the ${GATE_CHECK} diff (${d.out.trim().split('\n').pop() || 'git diff failed'})`;
  let inHunk = false, oldN = 0, newN = 0;
  for (const line of d.out.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (h) { inHunk = true; oldN = Number(h[1]); newN = Number(h[2]); continue; }
    if (!inHunk) {
      if (/^(diff --git |index |--- |\+\+\+ )/.test(line) || line === '') continue;
      return `not a text change of lines: "${line.slice(0, 80)}"`;
    }
    if (line === '' || line.startsWith('\\')) continue; // end of output, "\ No newline at end of file"
    const sign = line[0]; const body = line.slice(1);
    if (sign !== '-' && sign !== '+') return `unexpected diff line "${line.slice(0, 80)}"`;
    const n = sign === '-' ? oldN++ : newN++;
    if (n === 1) return `line 1 changed ("${body.slice(0, 60)}"); line 1 is never a comment`;
    if (!/^[ \t]*(#|$)/.test(body)) return `line ${n} is code: "${body.trim().slice(0, 60)}"`;
  }
  return null;
}
/** A diff that changes the gate's checks must change their self-test too, unless the coordinator set the row field
 *  and the change is comments only. Returns the refusal or null. */
function gateSelfTestProblem(files, t, wc, range) {
  if (!files.includes(GATE_CHECK) || files.includes(GATE_SELF_TEST)) return null;
  const id = t?.id ?? 'T-NNN'; const na = gateNa(t);
  if (!na) return `a gate check changes without its self-test: ${GATE_CHECK} changed, ${GATE_SELF_TEST} not. Add one fixture that must pass and one that must fail (a pure comment change: the coordinator sets the row field first, ${gateNaSet(id)})`;
  const bad = gateCommentOnlyProblem(wc, range); if (!bad) return null;
  return `a gate check changes without its self-test: ${GATE_CHECK} changed, ${GATE_SELF_TEST} not, and the change is not comment-only (${bad}). ${GATE_NA_FIELD} on ${id} covers a pure comment change only: add one fixture that must pass and one that must fail`;
}
/** Refuses a hand-off while processes live in the copy (judged before the tool starts anything of its own). */
function refuseLiveProcesses(wc) {
  const l = liveInCopy(wc);
  if (l === null) return void console.log('live processes: not checked (no /proc)');
  if (!l.length) return;
  die(`${l.length} live process(es) in ${wc}: stop them (or wait for them) and hand off again; a hand-off reports finished work only\n${l.map(procs.procLine).join('\n')}\n(${LIVE_LIMIT})`);
}

C.handoff = ({ pos, opt }) => {
  const id = normId(pos[0]); if (!opt.wc || !opt.by) die('handoff <id> --wc W --by A');
  refuseGateNaFlag(opt, 'handoff', id);
  const wc = wcTop(opt.wc); refuseOthersCopy(wc, opt.by, 'handoff', id);
  refuseLiveProcesses(wc);
  const t = getTask(id); const na = gateNa(t);
  const hold = holdAreaForHandoff(t, opt.by); let code = 1; // released below on every way out (die throws)
  try {
    const f = tryGit(['fetch', '-q', 'origin'], wc);
    if (!f.ok) die(`fetch from origin failed, so the base cannot be judged (nothing pushed): ${f.out.trim().split('\n').slice(-2).join(' / ')}`);
    const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], wc); const sha = git(['rev-parse', '--short', 'HEAD'], wc);
    if (branch === 'HEAD') die(`detached HEAD in ${wc}: check out your branch ${id}-<slug> first (a hand-off pushes a branch)`);
    const files = changedFiles(wc); const cls = classify(files); const tier = Math.max(cls.tier, t?.tier ?? 0);
    const dirty = git(['status', '--porcelain'], wc); if (dirty) die('uncommitted changes; commit by path first');
    const selfTest = gateSelfTestProblem(files, t, wc, `origin/${cfg.mainBranch}...HEAD`); if (selfTest) die(selfTest);
    const leak = t && boundaryProblem(t, files, { wc, from: tryGit(['merge-base', `origin/${cfg.mainBranch}`, 'HEAD'], wc).out, to: 'HEAD' }); if (leak) die(leak);
    const untested = testsProblem(t, tier, 'hand-off'); if (untested) die(untested); // effective tier: row or diff
    if (t && cls.tier > Number(t.tier ?? 0)) { // D-101 item 5: the diff is the safety net, as at land (exit 7); nothing raised here
      const top = cls.per.filter((x) => x.tier === cls.tier).map((x) => `${x.file}${x.unknown ? ' (unknown path = tier 2)' : ''}`);
      die(`branch diff classifies as tier ${cls.tier} > task tier ${t.tier}: ${top.slice(0, 5).join(', ')}${top.length > 5 ? ` and ${top.length - 5} more` : ''} (config/tiers.json). Nothing pushed: drop the file, or the coordinator raises the row (task set ${id} tier=${cls.tier}) and it is reviewed at tier ${cls.tier}`, 7);
    }
    refuseStaleAreaBase(t, wc);
    const impact = contractLines(files);
    const push = tryGit(['push', '-q', '-u', 'origin', `HEAD:refs/heads/${branch}`], wc);
    const r = runCheck('handoff', wc, opt.by, 0, id, { head: git(['rev-parse', 'HEAD'], wc) });
    const block = `HANDOFF ${id}\nbranch: ${branch} @ ${sha}${push.ok ? ' (pushed)' : ' (PUSH FAILED)'}\ntier: ${tier} (computed ${cls.tier}) areas: ${cls.areas.join(',') || '-'}\nfiles: ${files.length}${t?.area ? ` · area ${t.area}` : ''}\ncheck: ${r.status === 0 ? 'PASS' : 'FAIL'} in ${Math.round(r.ms / 1000)}s (${checkCommand('handoff', id)})${na && files.includes(GATE_CHECK) ? `\ngate self-test: not applicable (coordinator): ${na}` : ''}${impact.length ? `\n${impact.join('\n')}` : ''}\nevidence: (author adds: tests added, what was not tested)`;
    appendNote(id, opt.by, 'handoff', block); console.log(`\n${block}`);
    if (r.status === 0 && t && ['in-progress', 'changes-requested'].includes(t.status)) console.log(fmtTask(setTask(id, { status: 'in-review' })));
    code = r.status === 0 ? 0 : 1;
  } finally { if (hold) store.releaseLock(hold.name, hold.token); }
  process.exit(code);
};

// ---------------------------------------------------------------- merge-main (D-101 item 4, R9)
// The hooks know no agent, so the Bash guard blocks raw git merge/pull in pool copies and this is the allowed way:
// only the claim holder of the copy, for the claim's task, on that task's branch, with a clean tree. Fetch, then one
// --no-ff merge of origin/main with the standard title. No landing lock (lock order kept), no push. Every refusal
// before the merge changes nothing; a conflict (exit 6) leaves the merge for the author to resolve and commit by path.
C['merge-main'] = ({ pos, opt }) => {
  if (!pos[0] || !opt.wc || opt.wc === true || !opt.by || opt.by === true) die('merge-main <id> --wc W --by A; nothing merged');
  const id = normId(pos[0]); const by = String(opt.by);
  const c = poolNameOf(String(opt.wc)); if (!c) die(`merge-main: ${opt.wc} is not a pool copy (${cfg.pool.copies.join(', ')}); nothing merged`);
  let s; try { s = store.read(); } catch (e) { die(`merge-main: the claim store cannot be read (${String(e.message || e).split('\n')[0]}); nothing merged`); }
  const cl = s.claims?.[c];
  if (!cl) die(`merge-main: ${c} is not claimed: claim it first (team pool claim --holder ${by} --task ${id}); nothing merged`);
  if (!sameAgent(cl.holder, by)) { claimLog('refuse', { wc: c, by, holder: cl.holder, cmd: 'merge-main', task: id }); die(`merge-main: ${c} is held by ${cl.holder}${cl.task ? ` (${cl.task})` : ''}, not ${by}: merge only in your own copy; nothing merged`); }
  if (cl.task !== id) die(`merge-main: ${c} is claimed for ${cl.task || 'no task'}, not ${id}; nothing merged`);
  const wc = wcPath(c); const g = (args) => tryGit(args, wc, { timeout: 120_000 });
  const branch = g(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!branch.ok) die(`merge-main: git failed in ${c}: ${branch.out.trim().split('\n')[0] || 'no detail'}; nothing merged`);
  if (!branch.out.startsWith(`${id}-`)) die(`merge-main: ${c} is on ${branch.out === 'HEAD' ? 'a detached HEAD' : branch.out}, not a branch ${id}-<slug>; nothing merged`);
  if (fs.existsSync(path.join(wc, '.git', 'MERGE_HEAD'))) die(`merge-main: a merge is already in progress in ${c}: resolve and commit it by path (or git merge --abort); nothing merged`);
  const dirty = g(['status', '--porcelain']);
  if (!dirty.ok || dirty.out) die(`merge-main: ${dirty.ok ? 'uncommitted changes' : 'git status failed'} in ${c}: commit by path first; nothing merged`);
  const f = g(['fetch', '-q', 'origin']);
  if (!f.ok) die(`merge-main: fetch from origin failed: ${f.out.trim().split('\n').slice(-2).join(' / ') || 'no detail'}; nothing merged`);
  const main = `origin/${cfg.mainBranch}`;
  const head = g(['rev-parse', 'HEAD']).out; const tip = g(['rev-parse', main]);
  if (!tip.ok) die(`merge-main: ${main} not found after fetch; nothing merged`);
  if (g(['merge-base', '--is-ancestor', tip.out, 'HEAD']).ok) { console.log(`${c} ${branch.out}: up to date with ${main} (${tip.out.slice(0, 10)}); nothing merged`); return; }
  const m = g(['merge', '--no-ff', '--no-edit', '-m', `[${by}] ${id}: merge ${cfg.mainBranch} ${tip.out.slice(0, 10)}`, tip.out]);
  if (!m.ok) {
    const u = g(['diff', '--name-only', '--diff-filter=U']);
    if (u.ok && u.out) {
      appendLog('merges', { task: id, wc: c, by, ok: false, conflict: u.out.split('\n') });
      die(`merge-main: conflict merging ${main} into ${branch.out}; the merge is left in ${c} for you: resolve, git add <paths>, git commit (or git merge --abort)\n${u.out.split('\n').map((x) => `  ${x}`).join('\n')}`, 6);
    }
    g(['merge', '--abort']); if (g(['rev-parse', 'HEAD']).out !== head) g(['reset', '-q', '--hard', head]);
    die(`merge-main: git merge failed (not a conflict): ${m.out.trim().split('\n').slice(-3).join(' / ') || 'no detail'}; nothing merged`);
  }
  const sha = g(['rev-parse', 'HEAD']).out;
  appendLog('merges', { task: id, wc: c, by, ok: true, from: head, main: tip.out, sha });
  console.log(`${c} ${branch.out}: merged ${main} @ ${tip.out.slice(0, 10)} → ${sha.slice(0, 10)} (not pushed: hand off when ready)`);
};

// ---------------------------------------------------------------- landing checks (D-086 item 3)
// (b) Land order: every `deps` id must be settled: landed, or status in SETTLED (a row closed without a landing,
// e.g. done as not needed; D-086 A1). A paused dep blocks even if landed (provider first, dependency order, not
// arrival order; D-078 A3). An id found neither live nor in the archive is refused too. Returns the refusal or null.
function landOrderProblem(t) {
  const deps = String(t.deps || '').split(',').map((d) => d.trim()).filter(Boolean);
  if (!deps.length) return null;
  const all = [...loadTasks(), ...readJsonl(P('archive', 'tasks.jsonl'))];
  const unknown = []; const open = [];
  for (const d of deps) {
    const x = all.find((y) => y.id === d);
    if (!x) unknown.push(d); else if (x.status === 'paused' || !(x.landed || SETTLED.includes(x.status))) open.push(`${x.id} ${x.status}`);
  }
  if (unknown.length) return `${t.id} depends on ${unknown.join(', ')}, found neither live nor in the archive: land order cannot be judged; the coordinator fixes deps`;
  if (open.length) return `${t.id} depends on ${open.join(', ')}, not settled yet (landed or merged/qa-passed/accepted/done; paused blocks): the provider lands first (land order, not arrival order); land again after it`;
  return null;
}
// (a) Overlap: files changed on main since the branch's base (B = merge-base of origin/main and head) that the branch
// changed too, renames counted as delete + add, the root Cargo.lock left out (a mechanical merge; the gate judges it).
// Any git failure refuses (never "no overlap, so fine"). Returns the refusal or null.
function overlapProblem(wc, head) {
  const main = `origin/${cfg.mainBranch}`;
  const tip = tryGit(['rev-parse', main], wc); const b = tryGit(['merge-base', main, head], wc);
  if (!tip.ok || !b.ok || !b.out) return `cannot find the merge base of ${main} and the branch, so the overlap cannot be judged: ${(tip.ok ? b.out : tip.out).trim() || 'git merge-base failed'}`;
  if (b.out === tip.out) return null; // the branch holds all of main: nothing landed since its base
  const files = (from, to) => tryGit(['diff', '--name-only', '--no-renames', from, to], wc);
  const theirs = files(b.out, tip.out); const ours = files(b.out, head);
  if (!theirs.ok || !ours.ok) return `cannot list the changed files, so the overlap cannot be judged: ${(theirs.ok ? ours.out : theirs.out).trim() || 'git diff failed'}`;
  const mine = new Set(ours.out.split('\n').filter(Boolean));
  const common = theirs.out.split('\n').filter((f) => f && f !== 'Cargo.lock' && mine.has(f));
  if (!common.length) return null;
  // the landings that brought each file: first-parent commits of B..main, each compared with its first parent
  const log = tryGit(['log', '--first-parent', '--diff-merges=first-parent', '--no-renames', '--name-only', '--format=%x00%s', `${b.out}..${tip.out}`], wc);
  const by = new Map();
  if (log.ok) for (const chunk of log.out.split('\0').filter(Boolean)) {
    const [subject, ...fs_] = chunk.split('\n'); const who = /^Land (T-\d+):/.exec(subject)?.[1] || `"${subject.slice(0, 60)}"`;
    for (const f of fs_.filter(Boolean)) if (common.includes(f)) { const l = by.get(f) || []; if (!l.includes(who)) l.push(who); by.set(f, l); }
  }
  const shown = common.slice(0, 20).map((f) => `  ${f}${by.has(f) ? ` (${by.get(f).join(', ')})` : ''}`);
  return `files changed on main since your base by another landing: overlap with this branch (D-086)\n${shown.join('\n')}${common.length > 20 ? `\n  ... ${common.length - 20} more` : ''}\nthe author merges main and hands off again; the reviewer reads the merge diff only`;
}

C.land = ({ pos, opt }) => {
  const id = normId(pos[0]); if (!opt.wc || !opt.by) die('land <id> --wc W --by A');
  const t = getTask(id); if (!t) die(`no task ${id}`);
  if (t.status === 'changes-requested') die(changesRequestedNext(t)); // D-101 item 3: same refusal, the next step named
  if (t.status !== 'approved') die(`${id} is "${t.status}"; only approved tasks land`);
  if (sameAgent(t.owner, opt.by)) die('nobody lands their own task'); // any letter case (T-281); stays before the holder check
  if (coauthorOf(t, opt.by)) die(`nobody lands their own task: ${builtPart(t, opt.by)}`);
  refuseGateNaFlag(opt, 'land', id); const na = gateNa(t);
  const wc = wcTop(opt.wc); refuseOthersCopy(wc, opt.by, 'land', id);
  const s0 = store.read(); if (s0.nightly.state === 'red') die(`nightly is red${s0.nightly.cause ? '' : ' and untraced'}: landings stopped (team nightly clear "<cause>")`, 5);
  const ttl = cfg.lockTtlMin.landing * MIN;
  let token, t0 = Date.now();
  while (!(token = store.acquireLock('landing', opt.by, ttl, { task: id }))) {
    if (Date.now() - t0 > cfg.slotWaitTimeoutMin * MIN) die('landing lock wait timed out', 4); store.sleep(5000);
  }
  // Every way out before the push puts the copy back on the reviewer's branch, merge aborted (a conflict left it
  // half-merged on land/T-NNN before: retro 2026-12-05)
  let branch = null, switched = false;
  const restore = () => {
    if (!switched) return; switched = false;
    tryGit(['merge', '--abort'], wc); tryGit(['reset', '-q', '--hard'], wc); tryGit(['checkout', '-q', branch], wc); tryGit(['branch', '-q', '-D', `land/${id}`], wc);
  };
  const fail = (msg, code = 1) => { restore(); store.releaseLock('landing', token); appendLog('landings', { task: id, ok: false, reason: msg }); die(msg, code); };
  // D-086 3(c): an overlap or conflict refusal sends the row back (changes-requested + a note line): it frees the queue
  // place, and the re-hand-off is reviewed again (its merge diff) before it can land. A failed write keeps the refusal.
  const sendBack = (msg, code) => {
    restore(); let tail = `\n${id} is now changes-requested: the author merges main and hands off again; the reviewer reads the merge diff only`;
    try { setTask(id, { status: 'changes-requested' }); appendNote(id, opt.by, 'land', `refused (exit ${code}), status changes-requested: ${msg}`); }
    catch (e) { tail = `\nthe status of ${id} was not changed (${String(e.message || e).split('\n')[0]}): the coordinator sets it to changes-requested`; }
    fail(`${msg}${tail}`, code);
  };
  try {
    // D-086 item 3: every check below runs under the landing lock, after this fetch, before the merge
    const f = tryGit(['fetch', '-q', 'origin'], wc);
    if (!f.ok) fail(`fetch from origin failed, so overlap and land order cannot be judged (nothing landed): ${f.out.trim().split('\n').slice(-2).join(' / ') || 'git fetch failed'}`);
    branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], wc);
    if (branch === 'HEAD') fail('detached HEAD: check out the task branch to land it');
    if (git(['status', '--porcelain'], wc)) fail('working copy not clean');
    const head = git(['rev-parse', 'HEAD'], wc);
    const order = landOrderProblem(t); if (order) fail(order, 12);
    const branchFiles = tryGit(['diff', '--name-only', `origin/${cfg.mainBranch}...${head}`], wc);
    if (!branchFiles.ok) fail(`cannot list the branch's changed files, so the gate self-test rule cannot be judged: ${branchFiles.out.trim() || 'git diff failed'}`);
    const bf = branchFiles.out.split('\n').filter(Boolean);
    const selfTest = gateSelfTestProblem(bf, t, wc, `origin/${cfg.mainBranch}...${head}`); if (selfTest) fail(selfTest, 13);
    const overlap = overlapProblem(wc, head); if (overlap) sendBack(overlap, 11);
    const mainSha = git(['rev-parse', `origin/${cfg.mainBranch}`], wc);
    git(['checkout', '-q', '-B', `land/${id}`, `origin/${cfg.mainBranch}`], wc); switched = true;
    const m = tryGit(['merge', '--no-ff', '-m', `Land ${id}: ${t.title} [t${t.tier}]`, head], wc);
    if (!m.ok) { // a conflict leaves unmerged paths; anything else (no git identity, a hook, disk) is not the author's
      const unmerged = tryGit(['diff', '--name-only', '--diff-filter=U'], wc);
      if (unmerged.ok && unmerged.out) sendBack('merge conflict with main: author merges main, new hand-off needed', 6);
      fail(`merge failed (not a conflict): ${m.out.trim().split('\n').slice(-3).join(' / ') || 'git merge failed'}`);
    }
    const merged = git(['diff', '--name-only', `origin/${cfg.mainBranch}`, 'HEAD'], wc).split('\n').filter(Boolean);
    const leak = boundaryProblem(t, merged, { wc, from: `origin/${cfg.mainBranch}`, to: 'HEAD' }); if (leak) fail(leak, 9);
    const tier = Math.max(classify(merged).tier, t.tier);
    if (tier > t.tier) fail(`merged diff classifies as tier ${tier} > task tier ${t.tier}: re-review at tier ${tier}`, 7);
    const r = runCheck('gate', wc, opt.by, 10, id, { head, main: mainSha });
    if (r.status !== 0) fail('gate red on merged head: back to author');
    if (!store.renewLock('landing', token, ttl)) fail('landing lease lost during gate (fenced out); rerun land', 8);
    const p = tryGit(['push', '-q', 'origin', `HEAD:refs/heads/${cfg.mainBranch}`], wc, { env: { ...process.env, TEAM_FENCE: String(token) } });
    if (!p.ok) fail(`push refused (main moved or fence rejected): ${p.out.trim()}`);
    switched = false;
    const sha = git(['rev-parse', 'HEAD'], wc);
    tryGit(['push', '-q', 'origin', '--delete', branch], wc);
    git(['checkout', '-q', '--detach', `origin/${cfg.mainBranch}`], wc); git(['fetch', '-q', 'origin'], wc); tryGit(['branch', '-q', '-D', `land/${id}`], wc);
    store.transact((s) => { s.main = { sha, at: Date.now(), task: id }; });
    setTask(id, { status: 'merged', landed: stamp(), sha: sha.slice(0, 10) });
    appendNote(id, opt.by, 'landed', `main @ ${sha.slice(0, 10)} · gate ${Math.round(r.ms / 1000)}s${na && bf.includes(GATE_CHECK) ? `\ngate self-test: not applicable (coordinator): ${na}` : ''}`);
    appendLog('landings', { task: id, ok: true, area: t.area, sha, gateMs: r.ms, waitMs: Date.now() - t0 - r.ms });
    console.log(`LANDED ${id} main @ ${sha.slice(0, 10)}`);
    releaseLandedCopy(wc, opt.by, id);
  } catch (e) { restore(); throw e; } finally { store.releaseLock('landing', token); }
};
// D-074 R2 (amends D-041 C2, which stays dead: never "every claim of the landed task"): after LANDED, land frees only
// the copy it ran in, and only when its claim is the lander's, for the landed task, on a safe tree. Anything else is
// kept and the reason printed. Nothing here can fail the landing: an error keeps the claim and says so.
function releaseLandedCopy(wc, by, id) {
  const c = poolNameOf(wc); if (!c) return;
  let r;
  try {
    r = txn((s) => {
      const cl = s.claims[c]; if (!cl) return null; // an unclaimed copy: nothing to free
      if (cl.holder !== by) return { kept: `claimed by ${cl.holder}${cl.task ? ` (${cl.task})` : ''}, not ${by}` };
      if (cl.task !== id) return { kept: `its claim is for ${cl.task || 'no task'}, not ${id}` };
      const t = treeState(wcPath(c)); if (!t.safe) return { kept: t.reasons.join('; ') };
      return { freed: releaseCopy(s, c) };
    });
  } catch (e) { r = { kept: `release failed (${String(e.message || e).split('\n')[0]})` }; }
  if (!r) return;
  if (r.kept) return console.log(`kept ${c}: ${r.kept} (LANDED stands; its holder frees it: pool release ${c} --holder <holder>)`);
  try { claimLog('release', { ...r.freed, by: 'land' }); } catch (e) { console.log(`freed ${c}, but the claims log was not written (${String(e.message || e).split('\n')[0]}); LANDED stands`); return; }
  console.log(`freed ${c} (${by})${r.freed.head ? ` at ${r.freed.head.slice(0, 10)}` : ''}`);
  clearTargetIfShort(c);
}

// ---------------------------------------------------------------- patch apply (D-074 step 4, D-091 b)
// The coordinator applies an approved planning-tool patch under the landing lock. Checked before the lock and again
// under it: an improvement row; its newest REVIEW block starts "Result: approved", is not the owner's and stands after
// the BUILD note (P6: a recut after the review needs a new review); the BUILD note = the owner's newest EVIDENCE or BUILD
// block (P1), naming tracking/patches/T-NNN.patch (and -tests.patch when present) with the full 64-hex sha256 on the
// file's line; the patch touches tools/** and config/** only; tools/, config/, rules/ clean; `git apply --check`.
// A patch touching config/**, tools/lib/store.mjs or tools/lib/run-guard.mjs (the one tools file a running hand-off or
// landing loads late: runCmd spawns it per check) needs `Activation: quiet` and is applied only with no heavy slot and
// no hand-off mark held. Under the lock: git apply, the patched suite, commit by path; red = git apply -R, nothing
// committed. Only T-NNN.patch is applied: -tests.patch is the tester's part of it, checked by its sha only (P2).
const APPLY_LEASE_MS = 10 * MIN;
const QUIET_PATHS = (p) => p.startsWith('config/') || ['tools/lib/store.mjs', 'tools/lib/run-guard.mjs'].includes(p);
const APPLY_ROOTS = ['tools/', 'config/'];
// Paths come from git itself (`git apply --numstat -z`): it unquotes C-quoted names and reads spaced names exactly
// as `git apply` will write them; a header regex missed both (T-370 review). numstat names a renamed or copied file
// by its new path only, so the reverse read (-R) adds the old one. Each `diff --git` header must yield an entry in
// both reads, or the patch is refused (paths not known = not applied).
function patchPaths(file, text) {
  const out = new Set(); const headers = (text.match(/^diff --git /gm) || []).length;
  for (const dir of [[], ['-R']]) {
    const r = tryGit(['apply', ...dir, '--numstat', '-z', file], ROOT);
    if (!r.ok) return { error: r.out.trim().split('\n')[0] || 'git apply --numstat failed' };
    let entries = 0;
    for (const e of r.out.split('\0')) { const m = /^(?:\d+|-)\t(?:\d+|-)\t(.+)$/s.exec(e); if (m) { entries++; out.add(m[1]); } }
    if (entries < headers) return { error: `git reads ${entries} file(s) but the patch has ${headers} diff header(s)` };
  }
  return { paths: [...out].sort() };
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
function applyProblems(t, id) {
  if (t.kind !== 'improvement') return `${id} is a ${t.kind || 'product'} row: patch apply is for improvement rows (planning-tool work, D-074)`;
  const blocks = noteBlocks(id); const ix = (b) => blocks.indexOf(b);
  const reviews = blocks.filter((b) => b.kind === 'REVIEW'); const rev = reviews.at(-1);
  if (!rev) return `${id} has no REVIEW note block: a patch is applied only after "Result: approved" (D-074)`;
  if (!/^\s*Result:\s*approved\b/i.test(rev.body)) return `${id}: the newest REVIEW block (${rev.header}) is not "Result: approved"`;
  if (sameAgent(rev.by, t.owner)) return `${id}: the newest REVIEW block is by the owner (${rev.by}): nobody approves their own patch`;
  const build = blocks.filter((b) => sameAgent(b.by, t.owner) && ['EVIDENCE', 'BUILD'].includes(b.kind)).at(-1);
  if (!build) return `${id}: no BUILD note (an EVIDENCE or BUILD block by the owner ${t.owner || '-'}) naming the patch sha256`;
  if (ix(build) > ix(rev)) return `${id}: recut after review: needs a new review (the owner's BUILD note "${build.header}" stands after the approval "${rev.header}")`;
  const shaIn = (file) => {
    const esc = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`${esc}(?![\\w.-])[^\\n]*?\\bsha256[:=\\s]+([0-9a-fA-F]{64})(?![0-9a-fA-F])`).exec(build.body);
    return m ? m[1].toLowerCase() : null;
  };
  const files = [`tracking/patches/${id}.patch`, `tracking/patches/${id}-tests.patch`];
  for (const [i, f] of files.entries()) {
    if (!fs.existsSync(P(f))) { if (i === 0) return `${id}: no ${f}`; continue; }
    const want = shaIn(f);
    if (!want) return `${id}: no sha in the BUILD note for ${f} (the line names the file and its full sha256: "${f} sha256 <64 hex>"; "${build.header}")`;
    const got = sha256(fs.readFileSync(P(f)));
    if (got !== want) return `${id}: ${f} sha256 ${got} does not match the BUILD note (${want}): the patch changed after the note; recut + note, then review`;
  }
  const pp = patchPaths(files[0], fs.readFileSync(P(files[0]), 'utf8'));
  if (pp.error) return `${id}: cannot read the file list of ${files[0]} (${pp.error}): not applied`;
  const paths = pp.paths;
  if (!paths.length) return `${id}: ${files[0]} names no file (not a git diff)`;
  const outside = paths.filter((p) => !APPLY_ROOTS.some((r) => p.startsWith(r)) || p.split('/').includes('..'));
  if (outside.length) return `${id}: the patch touches ${outside.join(', ')}: planning-tool patches change ${APPLY_ROOTS.join(' and ')} only`;
  const activation = /^[ \t]*Activation:(.*)$/m.exec(build.body);
  if (!activation) return `${id}: the BUILD note has no "Activation:" line (D-074: what newly refuses or changes, and which open tasks it hits)`;
  const quiet = /^\s*quiet\b/i.test(activation[1]);
  const needQuiet = paths.filter(QUIET_PATHS);
  if (needQuiet.length && !quiet) return `${id}: the patch touches ${needQuiet.join(', ')}: its BUILD note needs "Activation: quiet" (applied only with no slot and no hand-off mark held; D-091)`;
  const dirty = tryGit(['status', '--porcelain', '--', 'tools', 'config', 'rules'], ROOT);
  if (!dirty.ok) return `cannot read git status of the planning repo: ${dirty.out.trim()}`;
  if (dirty.out) return `uncommitted changes under tools/, config/ or rules/ (commit by path or revert first):\n${dirty.out}`;
  const chk = tryGit(['apply', '--check', files[0]], ROOT);
  if (!chk.ok) {
    if (tryGit(['apply', '-R', '--check', files[0]], ROOT).ok) return `${id}: ${files[0]} is already applied`;
    return `${id}: ${files[0]} no longer applies (stale, recut): ${chk.out.trim().split('\n').slice(0, 3).join(' / ')}`;
  }
  return { patch: files[0], paths, quiet };
}
function quietHolders() {
  const s = store.read();
  const slots = liveSlots(s).map((x) => `slot ${x.id.split(':')[1] || '-'} held by ${x.holder}`);
  const marks = Object.entries(s.locks).filter(([k, l]) => k.startsWith('area-handoff:') && liveMark(l)).map(([k, l]) => `${k.split(':')[1]} hand-off of ${l.task} by ${l.holder}`);
  return [...slots, ...marks];
}
C.patch = ({ pos, opt }) => {
  if (pos.shift() !== 'apply') die('patch apply <id> --by coordinator');
  const id = normId(pos[0]);
  if (opt.by !== 'coordinator') die('patch apply is the coordinator\'s: --by coordinator');
  const check = () => {
    const t = loadTasks().find((x) => x.id === id); if (!t) die(`no live task ${id}`);
    const r = applyProblems(t, id); if (typeof r === 'string') die(r);
    if (r.quiet) { const h = quietHolders(); if (h.length) die(`${id} is "Activation: quiet": applied only when nothing runs; held now: ${h.join('; ')}. Wait and apply again`); }
    return r;
  };
  check();
  const poll = Number(process.env.TEAM_WAIT_POLL_MS || 5000); const t0 = Date.now(); let token;
  while (!(token = store.acquireLock('landing', 'coordinator', APPLY_LEASE_MS, { task: id, kind: 'apply' }))) {
    if (Date.now() - t0 > cfg.slotWaitTimeoutMin * MIN) die('landing lock wait timed out', 4);
    store.sleep(poll);
  }
  const waitedMs = Date.now() - t0; const t1 = Date.now(); let ok = false; let applied = null;
  const revert = () => {
    if (!applied) return '';
    const r = tryGit(['apply', '-R', applied.patch], ROOT); applied = null;
    const left = tryGit(['status', '--porcelain', '--', 'tools', 'config'], ROOT);
    return !r.ok ? `; REVERT FAILED (${r.out.trim()}): git apply -R by hand` : left.out ? `; tree not clean after the revert:\n${left.out}` : '; reverted, tree clean';
  };
  try {
    const r = check(); // again, under the lock
    const a = tryGit(['apply', r.patch], ROOT); if (!a.ok) die(`git apply failed: ${a.out.trim()}`);
    applied = r;
    const suite = runCmd(`"${process.execPath}" --test`, { cwd: ROOT, timeout: APPLY_LEASE_MS - MIN });
    const out = `${suite.stdout || ''}${suite.stderr || ''}`;
    process.stdout.write(out.split('\n').slice(-25).join('\n') + '\n');
    if (suite.status !== 0) die(`node --test red (status ${suite.status ?? suite.signal}) with ${r.patch} applied: back to the builder${revert()}`);
    if (!store.verifyLock('landing', token)) die(`landing lease lost during the apply (fenced out)${revert()}; rerun patch apply`, 8);
    const add = tryGit(['add', '--', ...r.paths.filter((p) => fs.existsSync(P(p)) || tryGit(['ls-files', '--error-unmatch', '--', p], ROOT).ok)], ROOT);
    if (!add.ok) die(`git add failed: ${add.out.trim()}${revert()}`);
    const c = tryGit(['commit', '-q', '-m', `[coordinator] ${id}: apply approved patch`, '--only', '--', ...r.paths], ROOT);
    if (!c.ok) { tryGit(['reset', '-q', '--', ...r.paths], ROOT); die(`git commit failed: ${c.out.trim()}${revert()}`); }
    applied = null;
    // commit by path, checked: nothing the patch wrote may stay outside the commit
    const left = tryGit(['status', '--porcelain', '--untracked-files=all', '--', 'tools', 'config', 'rules'], ROOT);
    if (!left.ok || left.out) die(`${id} committed @ ${git(['rev-parse', '--short', 'HEAD'], ROOT)}, but tools/, config/ or rules/ is not clean after the commit (the patch wrote files outside its parsed list):\n${left.out}\nfix by hand before any landing`, 9);
    ok = true;
    console.log(`APPLIED ${id} @ ${git(['rev-parse', '--short', 'HEAD'], ROOT)}: ${r.paths.length} file(s)`);
  } catch (e) { if (applied && !(e instanceof TeamError)) console.error(`team: unexpected error with the patch applied${revert()}`); throw e; } finally {
    store.releaseLock('landing', token);
    appendLog('applies', { task: id, waitedMs, heldMs: Date.now() - t1, ok });
  }
};

C.nightly = ({ pos }) => {
  if (pos[0] === 'clear') { store.transact((s) => { s.nightly = { ...s.nightly, state: 'traced', cause: pos.slice(1).join(' ') || die('cause required') }; }); return console.log('nightly cleared'); }
  if (pos[0] === 'show') { // read only: reading the result must never start a run (retro 2026-12-05)
    const n = store.read().nightly; const last = readJsonl(path.join(LOGS, 'nightly.jsonl')).slice(-1)[0];
    return console.log(`nightly ${n.state}${n.sha ? ` @ ${n.sha.slice(0, 10)}` : ''}${n.at ? ` ${stamp(n.at)}` : ''}${n.cause ? ` (${n.cause})` : ''}${last?.ms ? ` · last run ${Math.round(last.ms / 1000)}s` : ''}`);
  }
  if (pos[0] !== 'run') die('nightly run | show | clear "<cause>"');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-'));
  git(['clone', '-q', remoteUrl(), dir], ROOT); const sha = git(['rev-parse', 'HEAD'], dir);
  if (cfg.commands.install) runCmd(cfg.commands.install, { cwd: dir, stdio: 'inherit' });
  // the clean clone and its build output (in its own target/) go together, also when the check dies
  let r; try { r = runCheck('nightly', dir, 'nightly', 5, 'nightly'); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const state = r.status === 0 ? 'green' : 'red';
  store.transact((s) => { s.nightly = { state, sha, at: Date.now() }; });
  appendLog('nightly', { sha, state, ms: r.ms });
  console.log(`NIGHTLY ${state} @ ${sha.slice(0, 10)}`); process.exit(r.status === 0 ? 0 : 1);
};

C.usage = ({ pos }) => { const reading = pos.join(' '); if (!reading) die('usage <reading>'); store.transact((s) => { s.usage = { reading, at: Date.now() }; }); appendLog('usage', { reading }); console.log('recorded'); };

C.doctor = () => {
  const s = store.read(); const ts = loadTasks(); const issues = []; const b = cfg.budgets;
  for (const [n, l] of Object.entries(s.locks)) if (l.expiresAt < Date.now()) issues.push(`expired lock ${n} (${l.holder}) — release it`);
  for (const x of store.sweepSlots(holderGone)) issues.push(`${x.kind} of ${x.holder} (${x.id.split(':')[1] || '-'}) freed: process ${x.pid} is gone`);
  for (const [wc, c] of Object.entries(s.claims)) {
    if (c.expiresAt < Date.now()) issues.push(`expired claim ${wc} (${c.holder})`);
    const t = c.task && ts.find((x) => x.id === c.task); if (c.task && (!t || ['merged', 'qa-passed', 'accepted', 'done'].includes(t.status))) issues.push(`claim ${wc} on finished task ${c.task}`);
  }
  for (const [n, a] of Object.entries(s.agents)) if (Date.now() - a.since > 6 * 60 * MIN) issues.push(`agent ${n} open ${ago(a.since)} (long-open sessions cost context)`);
  for (const t of ts.filter((x) => x.status === 'in-progress')) if (!Object.values(s.agents).some((a) => a.task === t.id)) issues.push(`${t.id} in-progress but no running agent`);
  for (const t of ts) if (t.owner && t.owner === t.reviewer) issues.push(`${t.id} author = reviewer`);
  for (const c of cfg.pool.copies) {
    // the same rule as pool list and pool claim (copyState); counts only, never file names or contents
    const st = copyState(c, s);
    if (st.kind === 'blocked') issues.push(`${c}: blocked: ${st.reason} — not handed out; recover the work (WIP commit, push), or the coordinator pool adopts it`);
    if (st.kind === 'held' && fs.existsSync(path.join(wcPath(c), '.git'))) {
      const t = treeState(wcPath(c)); if (!t.safe) issues.push(`${c}: ${t.reasons.join('; ')} (held by ${st.holder}) — push the branch; never discard work`);
    }
    // an agent running in a copy someone else holds: a pool clash (counted by metrics, once per agent, copy and day)
    for (const [n, a] of Object.entries(s.agents)) {
      const cl = s.claims[c]; if (!cl || cl.holder === n || !sameCopy(a.wc, c)) continue;
      issues.push(`agent ${n} runs in ${c} held by ${cl.holder}${cl.task ? ` (${cl.task})` : ''}: stop one, or pool adopt ${c} --holder ${n} --task T --by coordinator`);
      const seen = readJsonl(path.join(LOGS, 'claims.jsonl')).some((r) => r.type === 'clash' && r.wc === c && r.agent === n && r.holder === cl.holder && r.at > Date.now() - 24 * 60 * MIN);
      if (!seen) claimLog('clash', { wc: c, agent: n, holder: cl.holder, task: cl.task || '' });
    }
  }
  const imp = ts.filter((t) => t.kind === 'improvement' && ['in-progress', 'in-review', 'approved'].includes(t.status)).length;
  if (imp > 1) issues.push(`${imp} improvement tasks open at once (cap: one slot)`);
  if (ts.length > b.tasksLive) issues.push(`tasks.jsonl has ${ts.length} live rows > ${b.tasksLive}: run archive`);
  const sl = lines(P('state', 'STATE.md')); if (sl > b.stateLines) issues.push(`STATE.md ${sl} lines > ${b.stateLines}: trim`);
  for (const f of noteFiles()) { const n = lines(path.join(NOTES, f)); if (n > b.noteLines) issues.push(`notes/${f} ${n} lines > ${b.noteLines}: move evidence to logs`); }
  for (const [f, k] of [['session-log.md', b.sessionLogEntries], ['decisions.md', b.decisionsEntries]]) {
    const n = fs.existsSync(P('tracking', f)) ? entriesOf(fs.readFileSync(P('tracking', f), 'utf8')).entries.length : 0;
    if (n > k) issues.push(`${f}: ${n} entries > ${k}: run archive`);
  }
  const nl = (fs.existsSync(P('tracking', 'lessons.md')) ? fs.readFileSync(P('tracking', 'lessons.md'), 'utf8').match(/^(## |- )/gm) || [] : []).length;
  if (nl > b.lessons) issues.push(`lessons.md: ${nl} entries > ${b.lessons}: retire lessons that became rules`);
  for (const i of scratchIssues()) issues.push(i);
  for (const i of idleRuns(s)) issues.push(i);
  for (const i of uncountedRuns()) issues.push(i);
  if (s.nightly.state === 'red') issues.push('nightly RED: landings stopped until traced');
  if (!cfg.project) issues.push('project not initialised: run node tools/init.mjs');
  for (const p of areasLib.problems(AREAS)) issues.push(`config/areas.json: ${p}`);
  for (const a of AREAS) if (a.maxHandoffQueue !== undefined && a.maxHandoffQueue !== areasLib.handoffDepth(a)) issues.push(`config/areas.json: area "${a.name}" maxHandoffQueue ${JSON.stringify(a.maxHandoffQueue)} not honoured: depth ${areasLib.handoffDepth(a)} (an integer 1..${areasLib.MAX_HANDOFF_QUEUE}, only on app|service|lib areas whose maxParallel is not 1; D-086)`);
  for (const t of ts) if (t.area && !areaByName(t.area)) issues.push(`${t.id} has unknown area "${t.area}"`);
  for (const i of memoryIssues()) issues.push(i);
  for (const i of diskIssues()) issues.push(i);
  const du = poolUsage(); const sizes = targetSizes();
  if (diskAt(du, DISK.warn)) issues.push(`disk ${disk.fmtPct(du.usedPct)} used >= ${DISK.warn}% (budgets.diskWarnPct): clear the target/ of the largest idle copies: ${idleList(idleTargets(s, sizes))}${diskAt(du, DISK.stop) ? `; claims are refused at ${DISK.stop}%` : ''}`);
  for (const l of disk.removalLeftovers(poolDir(), cfg.pool.copies)) if (!removerAlive(l.pid)) issues.push(`${l.copy}: leftover ${l.name} of an interrupted target/ removal: run "team clean --yes"`);
  for (const i of cargo.problems(cfg.cargo, ROOT)) issues.push(i);
  try { if (Date.now() - fs.statSync(P('state', 'store', '.mutex')).mtimeMs > 30_000) issues.push('stale store mutex state/store/.mutex (auto-cleared on next write)'); } catch {}
  console.log(issues.length ? issues.map((i) => `! ${i}`).join('\n') : 'doctor: all clear');
  console.log(`${diskLine(du)} · target/ ${sizes.map((x) => `${x.wc} ${disk.fmtBytes(x.bytes)}`).join(' · ') || '-'}`);
  for (const n of doctorNotices(s, ts)) console.log(`notice: ${n}`);
};
// Notices, never errors (D-091): waivers set before the basis rule are not re-judged, only listed; tool files changed
// in planning with no patch apply running (an apply killed between `git apply` and the commit: recovery git apply -R).
function doctorNotices(s, ts) {
  const out = [];
  const bare = ts.filter((t) => t.tests && !waiverBasis(t.tests).length).map((t) => t.id);
  if (bare.length) out.push(`waivers without a basis: ${bare.join(', ')} (not re-judged; set before D-091)`);
  const top = tryGit(['rev-parse', '--show-toplevel'], ROOT);
  if (top.ok && realOr(top.out) === realOr(ROOT)) {
    const dirty = tryGit(['status', '--porcelain', '--', 'tools', 'config'], ROOT);
    const applying = Object.values(s.locks).some((l) => l.kind === 'apply' && l.expiresAt > Date.now());
    if (dirty.ok && dirty.out && !applying) out.push(`tool files changed, no apply running: ${dirty.out.split('\n').length} path(s) under tools/ or config/ (a killed patch apply: git apply -R tracking/patches/T-NNN.patch; else commit by path)`);
  }
  return out;
}

// Runs with no activity (X-30, T-322; a run sat stale for hours before the owner found it). Report only: nothing is
// stopped, released or written. Activity = the newest of: the start, a file in its copy outside .git/ (doctor's own
// git status rewrites .git/index), a file in <root>/<name>/ of every scratch root, a note block by it. Build output
// (target/, node_modules/) is not walked: too big to stat at every doctor, and a build alone is not the agent working.
const WALK_SKIP = new Set(['.git', 'target', 'node_modules']);
function newerThan(dir, cutoff) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  for (const e of list) {
    if (WALK_SKIP.has(e.name)) continue;
    const f = path.join(dir, e.name);
    try { if (fs.lstatSync(f).mtimeMs >= cutoff) return true; } catch { continue; }
    if (e.isDirectory() && newerThan(f, cutoff)) return true;
  }
  return false;
}
function notedSince(name, cutoff) {
  for (const f of noteFiles({ taskOnly: true })) {
    try { if (fs.statSync(path.join(NOTES, f)).mtimeMs < cutoff) continue; } catch { continue; }
    const id = f.replace(/\.md$/, '');
    // the header stamp is UTC to the minute: a block written in this minute counts from its minute's start
    if (noteBlocks(id).some((b) => sameAgent(b.by, name) && Date.parse(`${b.header.split(' · ')[0].trim().replace(' ', 'T')}Z`) >= cutoff - MIN)) return true;
  }
  return false;
}
function idleRuns(s) {
  const limit = Number(cfg.budgets?.idleRunMinutes ?? 30); const cutoff = Date.now() - limit * MIN; const out = [];
  const sr = scratch.rule(ROOT); const roots = scratch.roots(sr);
  for (const [n, a] of Object.entries(s.agents)) {
    if (a.since >= cutoff) continue;
    if (a.wc && newerThan(wcPath(a.wc), cutoff)) continue;
    if (roots.some((r) => newerThan(path.join(r, n), cutoff))) continue;
    if (notedSince(n, cutoff)) continue;
    out.push(`agent ${n} (${a.task || '-'}): no activity for ${limit} min or more (started ${ago(a.since)} ago; no file in its copy or scratch folder, no note): check the run; if it is gone, agent stop ${n} --tokens N|unknown (report only)`);
  }
  return out;
}
// Runs stopped in the last 24 h without a token count (X-31, T-322), with the command that books them.
function uncountedRuns() {
  const since = Date.now() - 24 * 60 * MIN;
  return agentRuns().filter((r) => r.at >= since && !r.tokens).map((r) => `run of ${r.name} (${r.task || '-'}) stopped ${new Date(r.at).toISOString()} has no token count${r.lost ? ` (marked lost: ${r.lost})` : `: agent book ${r.name} --run ${new Date(r.at).toISOString()} --tokens N --by coordinator`}`);
}

// One count for doctor and archive (D-074 R1): an entry is a `## ` block, the unit archive trims.
function entriesOf(text) { const [head, ...entries] = text.split(/\n(?=## )/); return { head, entries }; }

// Scratch-root entries outside the allow-list (lib/scratch.mjs, the hooks' rule): listed, never deleted.
function scratchIssues() {
  const r = scratch.rule(ROOT);
  // key not set (a fresh project): silent here, the guards say it on first use; a bad value is reported
  if (r.error) return r.missing ? [] : [`scratch root unknown: ${r.error}; the guards block every /scratchpad path until it is fixed`];
  const by = new Map(); for (const x of scratch.strays(r)) by.set(x.root, [...(by.get(x.root) || []), x.entry]);
  return [...[...by].map(([root, es]) => `scratch root ${root}: ${es.length} entr${es.length > 1 ? 'ies' : 'y'} outside the agent folders (nothing deleted; move into the owner's folder): ${es.join(' ')}`),
    // scripts that name a pool copy (D-085 item 4c): one line per file, nothing deleted
    ...scratch.copyNamingFiles(r).map((x) => `scratch file ${x.file} ${x.why}: take the copy as $1 or $TEAM_WC (nothing deleted)`)];
}

// ---------------------------------------------------------------- disk hygiene (previous-project lesson)
// Leftovers = anything in the pool folder that is not a configured copy. Kept if an agent runs in it or it holds work.
function leftovers() {
  const s = store.read(); const remove = []; const keep = [];
  for (const p of disk.poolOrphans(P(cfg.pool.dir), [...cfg.pool.copies, '.cargo'])) { // .cargo: the cap for cargo runs outside the tool
    const busy = Object.values(s.agents).some((a) => a.wc && path.basename(a.wc) === path.basename(p));
    const work = fs.existsSync(path.join(p, '.git')) && !treeState(p).safe; // the safe-tree rule of copyState (D-041)
    (busy || work ? keep : remove).push(p);
  }
  return { remove, keep };
}
function diskIssues() {
  const issues = []; const { remove, keep } = leftovers();
  if (remove.length) issues.push(`${remove.length} leftover item(s) in ${cfg.pool.dir}/: run "team clean"`);
  keep.forEach((p) => issues.push(`leftover ${path.relative(ROOT, p)} has a running agent or unsaved work: recover it first`));
  ['pool', 'remote'].filter((d) => fs.existsSync(P(d))).forEach((d) => issues.push(`${d}/ exists inside the planning folder: product files live only in ${path.dirname(P(cfg.pool.dir))}`));
  const poolDir = P(cfg.pool.dir); const inside = !path.relative(ROOT, poolDir).startsWith('..');
  [...disk.bigFiles(ROOT, cfg.budgets.bigFileMB * 1048576, [P('.git'), P(cfg.remote)]),
    ...(inside ? [] : disk.bigFiles(poolDir, cfg.budgets.bigFileMB * 1048576))]
    .forEach((f) => issues.push(`${(f.size / 1048576).toFixed(0)} MB ${path.relative(ROOT, f.file)} > ${cfg.budgets.bigFileMB} MB: delete, or keep one shared copy`));
  return issues;
}
C.clean = ({ opt }) => {
  const { remove, keep } = leftovers();
  remove.forEach((p) => { console.log(`${opt.yes ? 'removed' : 'would remove'} ${path.relative(ROOT, p)}`); if (opt.yes) disk.removeTree(p); });
  // leftovers of an interrupted target/ removal (D-098 item 2); one whose remover still runs is left to it
  for (const l of disk.removalLeftovers(poolDir(), cfg.pool.copies)) {
    if (removerAlive(l.pid)) { console.log(`kept ${l.copy}/${l.name} (process ${l.pid} is removing it)`); continue; }
    console.log(`${opt.yes ? 'removed' : 'would remove'} ${l.copy}/${l.name}`);
    if (opt.yes) { const err = disk.removeAside(l.path); if (err) console.log(`warning: ${l.copy}/${l.name} not fully removed: ${err}`); }
    else remove.push(l.path);
  }
  keep.forEach((p) => console.log(`kept ${path.relative(ROOT, p)} (running agent or unsaved work)`));
  if (!opt.yes && remove.length) console.log('run with --yes to remove');
};

C.archive = () => {
  const b = cfg.budgets; const cutoff = Date.now() - b.archiveDoneAfterDays * 24 * 60 * MIN; let moved = 0;
  fs.mkdirSync(P('archive', 'notes'), { recursive: true });
  store.exclusive(() => {
    const ts = loadTasks(); const keep = [];
    for (const t of ts) {
      if (t.status === 'done' && Date.parse(t.updated.replace(' ', 'T') + 'Z') < cutoff) {
        fs.appendFileSync(P('archive', 'tasks.jsonl'), JSON.stringify(t) + '\n');
        const nf = noteFile(t.id); if (fs.existsSync(nf)) fs.renameSync(nf, P('archive', 'notes', path.basename(nf)));
        moved++;
      } else keep.push(t);
    }
    saveTasks(keep);
  });
  const trimEntries = (file, keepN, filterArchivable = () => true) => {
    const f = P('tracking', file); if (!fs.existsSync(f)) return;
    const { head, entries } = entriesOf(fs.readFileSync(f, 'utf8'));
    const arch = entries.filter((e, i) => filterArchivable(e) && i < entries.length - keepN);
    if (!arch.length) return;
    fs.appendFileSync(P('archive', file), arch.join('\n') + '\n');
    fs.writeFileSync(f, [head, ...entries.filter((e) => !arch.includes(e))].join('\n'));
    moved += arch.length;
  };
  trimEntries('session-log.md', b.sessionLogEntries);
  trimEntries('decisions.md', b.decisionsEntries);
  trimEntries('owner-decisions.md', 0, (e) => /Status: decided/.test(e));
  trimEntries('escalations.md', 0, (e) => /Status: (resolved|closed)/.test(e));
  trimEntries('product-questions.md', 0, (e) => /Status: answered/.test(e));
  for (const name of ['runs', 'slots', 'landings', 'usage', 'nightly', 'agents']) {
    const f = path.join(LOGS, `${name}.jsonl`); if (!fs.existsSync(f)) continue;
    const rows = readJsonl(f); const old = rows.filter((r) => r.at < Date.now() - 30 * 24 * 60 * MIN);
    if (old.length) { fs.appendFileSync(P('archive', `${name}.jsonl`), old.map((r) => JSON.stringify(r)).join('\n') + '\n'); fs.writeFileSync(f, rows.filter((r) => !old.includes(r)).map((r) => JSON.stringify(r)).join('\n') + '\n'); moved += old.length; }
  }
  // Dated pages: keep the newest few live (the session-end review reads today's and the previous page).
  for (const [dir, keepN] of [['tracking/reviews', 2], ['research/daily', 4]]) {
    const d = P(dir); if (!fs.existsSync(d)) continue;
    const old = fs.readdirSync(d).filter((n) => n !== '.gitkeep').map((n) => ({ n, t: fs.statSync(path.join(d, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t).slice(keepN).filter((x) => x.t < Date.now() - (b.archiveFilesAfterDays ?? 14) * 24 * 60 * MIN);
    if (old.length) fs.mkdirSync(P('archive', path.basename(dir)), { recursive: true });
    for (const x of old) { fs.renameSync(path.join(d, x.n), P('archive', path.basename(dir), x.n)); moved++; }
  }
  const ep = P('tracking', 'epics');
  for (const n of fs.existsSync(ep) ? fs.readdirSync(ep).filter((x) => x.endsWith('.md')) : []) {
    const f = path.join(ep, n);
    if (/^Status: done\b/m.test(fs.readFileSync(f, 'utf8')) && fs.statSync(f).mtimeMs < cutoff) {
      fs.mkdirSync(P('archive', 'epics'), { recursive: true }); fs.renameSync(f, P('archive', 'epics', n)); moved++;
    }
  }
  console.log(`archived ${moved} item(s) → archive/ (read only through "team find")`);
  if (moved) console.log('roll-up check: anything still in force from what moved has its one line in state/BRIEF.md');
};

// Slot wait and clean-clone check time (T-038): medians, one method; '-' when there is no run that day
const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const secs = (ms) => (ms === null ? '-' : `${Math.round(ms / 1000)}s`);
// Pool clashes (D-041, one method): copies a day with an adopt or a doctor finding "agent runs in a copy held by
// another"; near misses: copies a day with a refusal (claim skipped it, hand-off/land/release refused). Done = 0 clashes.
const poolClashes = (rows) => [new Set(rows.filter((r) => ['adopt', 'clash'].includes(r.type)).map((r) => r.wc)).size,
  new Set(rows.filter((r) => r.type === 'refuse').map((r) => r.wc)).size];
// ---------------------------------------------------------------- one report window (D-060 A)
// metrics, cost and uncounted take one window, so every number of a report counts the same runs. Default = the
// current session (from its start mark to its end mark or now); --session prev; --days N = the last N days as before.
// Session marks: state/logs/sessions.jsonl, written by `team session start|end` (no mark existed before T-184).
// The window uses the marks' own times only. No start mark = an error, never a silent fall back to days.
function daysWindow(days) {
  const from = Date.now() - days * 24 * 60 * MIN;
  return { days, from, to: Infinity, label: `Last ${days} days`, has: (r) => r.at >= from };
}
function sessionWindow(which) {
  const marks = readJsonl(path.join(LOGS, 'sessions.jsonl')).sort((a, b) => a.at - b.at);
  const starts = marks.map((m, i) => [m, i]).filter(([m]) => m.type === 'start');
  const [m, i] = starts[which === 'prev' ? starts.length - 2 : starts.length - 1] || [];
  if (!m) die(which === 'prev' ? 'no previous session: only one session start mark (team session start)' : 'no session start mark: the coordinator runs `team session start` at session start (or give --days N)');
  const next = marks.slice(i + 1).find((x) => x.type === 'end' || x.type === 'start');
  const from = m.at; const to = next ? next.at : Infinity;
  return { from, to, label: `${which === 'prev' ? 'Previous session' : 'Session'} ${stamp(from)} → ${next ? stamp(to) : 'now'}`, has: (r) => r.at >= from && r.at < to };
}
function windowOf(opt, defaultDays) {
  if (opt.days !== undefined && opt.session !== undefined) die('give --days N or --session prev, not both');
  if (opt.days !== undefined) return daysWindow(Number(opt.days || defaultDays));
  if (opt.session !== undefined && !['prev', 'current'].includes(opt.session)) die('--session prev|current');
  return sessionWindow(opt.session === 'prev' ? 'prev' : 'current');
}
C.session = ({ pos }) => {
  const type = pos[0]; if (!['start', 'end'].includes(type)) die('session start|end');
  appendLog('sessions', { type }); console.log(`session ${type} marked ${stamp()}`);
};

C.metrics = ({ opt }) => {
  // --days N: one row per day, exactly as before T-184; otherwise one row for the session window (D-060 A)
  const w = windowOf(opt, 3); const dayMs = 24 * 60 * MIN; const now = Date.now();
  const spans = w.days !== undefined
    ? Array.from({ length: w.days }, (_, i) => w.days - 1 - i).map((d) => { const z = now - d * dayMs; return { a: now - (d + 1) * dayMs, z, label: new Date(z).toISOString().slice(0, 10) }; })
    : [{ a: w.from, z: Math.min(w.to, now + 1), label: w.label }];
  const since = w.from;
  const allTasks = [...loadTasks(), ...readJsonl(P('archive', 'tasks.jsonl'))]; const kind = Object.fromEntries(allTasks.map((t) => [t.id, t.kind]));
  // Landings: first-parent merge commits on main titled "Land T-NNN:" (one method; never hand counts)
  let land = [];
  const wc = cfg.pool.copies.map(wcPath).find((d) => fs.existsSync(path.join(d, '.git')));
  if (wc) {
    tryGit(['fetch', '-q', 'origin'], wc);
    const gitSince = w.days !== undefined ? `${w.days + 1} days ago` : new Date(since - dayMs).toISOString();
    const log = tryGit(['log', '--first-parent', `origin/${cfg.mainBranch}`, `--since=${gitSince}`, '--format=%ct\t%s'], wc);
    if (log.ok) land = log.out.split('\n').filter((l) => /\tLand T-\d+:/.test(l)).map((l) => { const [ct, sub] = l.split('\t'); return { at: Number(ct) * 1000, id: /Land (T-\d+)/.exec(sub)[1] }; });
  }
  // Patch-flow landings (D-074): the coordinator's "[coordinator] T-NNN: apply approved patch" commits on the planning
  // repo's first-parent history; a recut applied again in the same row counts once. No planning git = none (T-281).
  let applies = [];
  const top = tryGit(['rev-parse', '--show-toplevel'], ROOT);
  if (top.ok && realOr(top.out) === realOr(ROOT)) {
    const gitSince = w.days !== undefined ? `${w.days + 1} days ago` : new Date(since - dayMs).toISOString();
    const log = tryGit(['log', '--first-parent', 'HEAD', `--since=${gitSince}`, '--format=%ct\t%s'], ROOT);
    if (log.ok) applies = log.out.split('\n').map((l) => /^(\d+)\t\[coordinator\] (T-\d+): apply approved patch\b/.exec(l)).filter(Boolean).map((m) => ({ at: Number(m[1]) * 1000, id: m[2] }));
  }
  const logs = (n) => readJsonl(path.join(LOGS, `${n}.jsonl`)).filter((r) => r.at >= since);
  const notesText = noteFiles().map((f) => fs.readFileSync(path.join(NOTES, f), 'utf8'));
  // Review rounds per task: {result, at} with at = the block's header stamp (minutes, UTC; as stamp() writes it)
  const reviews = notesText.map((t) => [...t.matchAll(/· REVIEW\n(?:Result|result): ?([a-z-]+)/g)].map((m) => {
    const h = /^### (\d{4}-\d\d-\d\d \d\d:\d\d) /.exec(t.slice(t.lastIndexOf('\n### ', m.index) + 1)); return { result: m[1], at: h ? h[1] : '' };
  }));
  // days: every live note, as before; session: tasks whose first review falls in the window
  const inWin = (r) => w.days !== undefined || (r[0].at >= stamp(w.from) && (w.to === Infinity || r[0].at <= stamp(w.to)));
  const firsts = reviews.filter((r) => r.length && inWin(r)); const rej = firsts.filter((r) => r[0].result !== 'approved').length;
  const rows = [];
  for (const { a, z, label } of spans) {
    const A = applies.filter((x) => x.at >= a && x.at < z);
    const L = [...land.filter((x) => x.at >= a && x.at < z), ...A.filter((x, i) => A.findIndex((y) => y.id === x.id) === i)];
    const imp = L.filter((x) => kind[x.id] === 'improvement').length;
    const runs = logs('runs').filter((r) => r.at >= a && r.at < z); const slots = logs('slots').filter((r) => r.at >= a && r.at < z);
    rows.push([label, `${L.length - imp} / ${imp}`, L.length ? `${Math.round((100 * imp) / L.length)}%` : '-',
      redCell(runs, w.days !== undefined), runs.filter((r) => r.retry).length,
      slots.filter((s) => s.waitedMs > 1000).length, secs(median(slots.map((s) => s.waitedMs))), `${Math.round(Math.max(0, ...slots.map((s) => s.waitedMs)) / MIN)}m`,
      secs(median(slots.filter((s) => s.heldMs !== undefined).map((s) => s.heldMs))), secs(median(runs.filter((r) => r.kind === 'nightly').map((r) => r.ms))),
      logs('landings').filter((r) => r.at >= a && r.at < z && !r.ok).length,
      ...poolClashes(logs('claims').filter((r) => r.at >= a && r.at < z))]);
  }
  // Area-full hand-off refusals (D-086 item 4): one line, only when there were any (the table stays as it was)
  const full = spans.map(({ a, z, label }) => [label, logs('handoffs').filter((r) => r.type === 'area-full' && r.at >= a && r.at < z).length]);
  const fullTotal = full.reduce((n, [, c]) => n + c, 0);
  const fullLine = fullTotal ? `- Area-full hand-off refusals${full.length > 1 ? ` per ${w.days !== undefined ? 'day' : 'window'}: ${full.map(([l, c]) => `${l} ${c}`).join(' · ')} · total` : ''}: ${fullTotal}\n` : '';
  // Tests-first waivers in the window (D-091 c, M3); session window only: --days keeps its pre-T-184 output (D-091 A1)
  const wv = logs('waivers').filter((r) => r.at < Math.min(w.to, now + 1));
  const waiverLine = w.days !== undefined ? '' : `- Tests-first waivers: set ${wv.filter((r) => !r.refused && !r.clear).length} · refused ${wv.filter((r) => r.refused).length} · cleared ${wv.filter((r) => r.clear && !r.refused).length}\n`;
  const s = store.read();
  const md = `# Metrics ${stamp()}\n\n| ${w.days !== undefined ? 'Day' : 'Window'} | Landings prod/impr | Impr share (≤${cfg.improvementCapPct}%) | Red checks/runs | Logged retries (≤${cfg.flakeRetriesPerDay}) | Slot waits >1s | Median wait | Longest wait | Median slot hold | Clean-clone check (nightly, median) | Failed landings | Pool clashes | Pool near misses |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|\n${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}\n\n- First-pass rejection (${w.days !== undefined ? 'live notes' : 'tasks first reviewed in this window'}): ${firsts.length ? `${rej}/${firsts.length} = ${Math.round((100 * rej) / firsts.length)}%` : '-'} · multi-round tasks: ${firsts.filter((r) => r.length > 1).length}\n- Nightly: ${s.nightly.state} · usage: ${s.usage ? s.usage.reading : 'not recorded'} · agents running now: ${Object.keys(s.agents).length}\n${fullLine}${waiverLine}- Not counted by this script (record by hand in the end-of-session page, same source every day): usage share by role, long-open session share, escaped defects by tier, serious defects by stage, idle slot minutes.\n`;
  const dir = P('research', 'daily'); fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, `${new Date().toISOString().slice(0, 10)}-metrics.md`); fs.writeFileSync(out, md); console.log(md); console.log(`→ ${path.relative(ROOT, out)}`);
};

// Red checks/runs (D-091 c): `7/66 (change 5 · other 2: flake 0, environment 1, merged-main 1)`; red rows with no
// known cause (before T-370) are `unsplit N`, shown only when N > 0, never guessed. --days N: the plain r/n (A1).
function redCell(runs, plain) {
  const red = runs.filter((r) => !r.pass); const cell = `${red.length}/${runs.length}`;
  if (plain) return cell;
  const n = Object.fromEntries(RED_CAUSES.map((c) => [c, red.filter((r) => r.cause === c).length]));
  const unsplit = red.filter((r) => !RED_CAUSES.includes(r.cause)).length;
  return `${cell} (change ${n.change} · other ${n.flake + n.environment + n['merged-main']}: flake ${n.flake}, environment ${n.environment}, merged-main ${n['merged-main']}${unsplit ? ` · unsplit ${unsplit}` : ''})`;
}

C.dashboard = () => {
  const s = store.read(); const ts = loadTasks(); const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cols = ['to-do', 'in-progress', 'in-review', 'changes-requested', 'approved', 'merged', 'qa-passed', 'accepted'];
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  const ods = dash.openDecisions(read(P('tracking', 'owner-decisions.md')));
  const edir = P('tracking', 'epics');
  const epics = (fs.existsSync(edir) ? fs.readdirSync(edir) : []).filter((f) => /^E-.*\.md$/.test(f)).sort().map((f) => dash.parseEpic(read(path.join(edir, f)), f.replace(/\.md$/, '')));
  const byStory = {}; ts.filter((t) => t.story).forEach((t) => (byStory[t.story] ||= []).push(`${t.id} ${t.status}`));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Team dashboard</title>
<style>:root{color-scheme:light dark;--l:#8884}body{font:14px system-ui,sans-serif;margin:16px}h1{font-size:18px}.b{display:grid;grid-template-columns:repeat(${cols.length},minmax(140px,1fr));gap:8px;overflow-x:auto}.c{border:1px solid var(--l);border-radius:8px;padding:6px}.c h2{font-size:12px;margin:0 0 6px;text-transform:uppercase;opacity:.7}.t{border:1px solid var(--l);border-radius:6px;padding:4px 6px;margin:4px 0;font-size:12px}table{border-collapse:collapse}td,th{border:1px solid var(--l);padding:3px 8px;text-align:left}.ep h2{font-size:15px;margin:12px 0 4px}.sp{margin:2px 0 2px 8px}.sp ul{margin:4px 0;padding-left:20px}.st{display:inline-block;min-width:72px;font-size:11px;border-radius:4px;padding:0 4px;border:1px solid var(--l)}.st.ok{background:#2a72}.st.go{background:#e902}.st.rd{background:#36c2}.od{border:1px solid var(--l);border-left:4px solid #e90;border-radius:6px;padding:6px 8px;margin:6px 0;max-width:960px}.od p{margin:4px 0 0;font-size:13px}</style></head><body>
<h1>Team ${esc(s.status)} · nightly ${esc(s.nightly.state)} · main ${esc(s.main.sha?.slice(0, 8) || '?')} · generated ${stamp()}</h1>
<div class="b">${cols.map((c) => `<div class="c"><h2>${c} (${ts.filter((t) => t.status === c).length})</h2>${ts.filter((t) => t.status === c).map((t) => `<div class="t"><b>${t.id}</b> t${t.tier} ${esc(t.title)}<br><small>${esc(t.owner || '-')} → ${esc(t.reviewer || '-')} · ${t.kind}</small></div>`).join('')}</div>`).join('')}</div>
${dash.decisionsPanel(ods, esc)}
<h1>Agents</h1><table><tr><th>Name</th><th>Role</th><th>Task</th><th>Copy</th><th>Open</th></tr>${Object.entries(s.agents).map(([n, a]) => `<tr><td>${esc(n)}</td><td>${esc(a.role)}</td><td>${esc(a.task)}</td><td>${esc(a.wc)}</td><td>${ago(a.since)}</td></tr>`).join('')}</table>
<h1>Locks</h1><table><tr><th>Lock</th><th>Holder</th><th>Expires</th></tr>${Object.entries(s.locks).map(([n, l]) => `<tr><td>${esc(n)}</td><td>${esc(l.holder)}</td><td>${left(l.expiresAt)}</td></tr>`).join('')}</table>
${dash.epicsPanel(epics, esc, byStory)}
</body></html>`;
  fs.writeFileSync(P('dashboard.html'), html); console.log('→ dashboard.html');
  const unparsed = epics.flatMap((e) => e.unparsed); // drift shows here, not in a test on live data (D-089)
  if (unparsed.length) console.error(`${unparsed.length} story rows not understood: ${unparsed.join(', ')}`);
};

// ---------------------------------------------------------------- areas: the product map, and adding a deployable
C.areas = ({ opt }) => {
  if (!AREAS.length) return console.log('no areas (config/areas.json missing)');
  const ts = loadTasks(); const s = store.read();
  if (opt.contract) {
    const c = opt.contract; const p = AREAS.filter((a) => a.provides.includes(c)).map((a) => a.name); const u = AREAS.filter((a) => a.consumes.includes(c)).map((a) => a.name);
    return console.log(`contract ${c}: provider ${p.join(', ') || '-'} · consumers ${u.join(', ') || '-'} · files contracts/${c}/`);
  }
  for (const a of AREAS) {
    const open = ts.filter((t) => t.area === a.name && !SETTLED.includes(t.status)).length;
    const run = Object.values(s.agents).filter((x) => x.task && ts.find((t) => t.id === x.task)?.area === a.name).length;
    const q = areaQueue(a.name, s, ts); // hand-off queue use/depth (D-086 item 4)
    console.log(`${a.name.padEnd(14)} ${a.kind.padEnd(11)} ${(a.dir || a.paths[0]).padEnd(22)} open ${open} · running ${run}/${a.maxParallel} · queue ${q.used}/${areasLib.handoffDepth(a)}${a.provides.length ? ` · provides ${a.provides.join(',')}` : ''}${a.consumes.length ? ` · consumes ${a.consumes.join(',')}` : ''}${a.model ? ` · model ${a.model}` : ''}`);
  }
};
C.area = ({ pos, opt }) => {
  const sub = pos.shift(); const name = pos.shift();
  if (sub !== 'add' || !name) die('area add <name> --kind app|service|lib [--dir D] [--model M]');
  if (!areasLib.validName(name)) die('area names: lowercase letters, digits and -, starting with a letter');
  if (!areasLib.DEPLOYABLE.includes(opt.kind)) die(`--kind ${areasLib.DEPLOYABLE.join('|')}`);
  const doc = areasDoc(); if (doc.areas.some((a) => a.name === name)) die(`area ${name} exists`);
  const dir = opt.dir && opt.dir !== true ? String(opt.dir).replace(/\\/g, '/').replace(/\/$/, '') : areasLib.defaultDir(name, opt.kind);
  const entry = { name, kind: opt.kind, dir, provides: [], consumes: [], ...(opt.model && opt.model !== true ? { model: opt.model } : {}) };
  const firstShared = doc.areas.findIndex((a) => areasLib.SHARED.includes(a.kind));
  doc.areas.splice(firstShared < 0 ? doc.areas.length : firstShared, 0, entry);
  fs.writeFileSync(AREAS_FILE, JSON.stringify(doc, null, 2) + '\n');
  const t = store.exclusive(() => {
    const ts = loadTasks(); const n = [...ts, ...readJsonl(P('archive', 'tasks.jsonl'))].reduce((m, x) => Math.max(m, Number(x.id.slice(2))), 0) + 1;
    const t = { id: `T-${String(n).padStart(3, '0')}`, title: `Scaffold area ${name}: ${dir}/AREA.md + ${dir}/check.sh (from planning templates/area)`, story: '', kind: 'product',
      tier: 1, path: 'light', owner: '', reviewer: '', criteria: `${dir}/AREA.md filled from the template; ${dir}/check.sh runs and passes; scripts/check.sh --area ${dir} runs it`,
      deps: '', design: '', area: name, status: 'to-do', created: stamp(), updated: stamp() };
    ts.push(t); saveTasks(ts); return t;
  });
  console.log(`added area ${name} (${opt.kind}) at ${dir}\n${fmtTask(t)}\nNext: the tech lead sets provides/consumes in config/areas.json with the design that introduces its contracts.`);
};

// ---------------------------------------------------------------- next: the refill order, computed (never re-derived by hand)
const SETTLED = ['merged', 'qa-passed', 'accepted', 'done'];
C.next = () => {
  const s = store.read(); const ts = loadTasks(); const arch = readJsonl(P('archive', 'tasks.jsonl'));
  const statusOf = (id) => (ts.find((t) => t.id === id) || arch.find((t) => t.id === id))?.status;
  const unmet = (t) => String(t.deps || '').split(',').map((d) => d.trim()).filter(Boolean).filter((d) => !SETTLED.includes(statusOf(d)));
  const busy = new Set(Object.values(s.agents).map((a) => a.task).filter(Boolean));
  const idle = (st) => ts.filter((t) => t.status === st && !busy.has(t.id));
  const free = Math.max(0, cfg.developers - Object.values(s.agents).filter((a) => ['developer', 'reviewer'].includes(a.role)).length);
  const model = (t) => (Number(t.tier) < 2 && areaByName(t.area)?.model) || cfg.models.developer[String(t.tier ?? 1)] || cfg.models.developer['1'];
  const running = (area) => Object.values(s.agents).filter((a) => a.task && getTask(a.task)?.area === area).length;
  const who = (t) => (areaByName(t.area)?.kind === 'integration' ? 'qa' : 'developer');
  const ids = (a) => a.map((t) => t.id).join(' ');
  const out = [`Developer slots: ${free} free of ${cfg.developers}${s.nightly.state === 'red' ? ' · NIGHTLY RED: no landings until traced' : ''}`];
  const each = (label, list, f) => list.forEach((t) => out.push(`${label} ${t.id}${t.area ? ` @${t.area}` : ''} ${f(t)} · ${t.title}`));
  if (idle('qa-failed').length) out.push(`BUGS first (make bug tasks): ${ids(idle('qa-failed'))}`);
  each('RESUME', [...idle('changes-requested'), ...idle('paused')], (t) => `→ ${t.owner || '?'} build (${model(t)})`);
  each('REVIEW', idle('in-review'), (t) => `→ ${t.reviewer || '?'} review${t.path === 'light' ? '+land' : ''} (${model(t)})`);
  each('LAND', idle('approved'), (t) => `→ ${t.reviewer || '?'} land`);
  if (idle('merged').length) out.push(`QA batch (one qa run): ${ids(idle('merged'))}`);
  if (idle('qa-passed').length) out.push(`ACCEPTANCE batch (one product-owner run): ${ids(idle('qa-passed'))}`);
  const todo = idle('to-do'); const open = todo.filter((t) => !unmet(t).length);
  const needDesign = open.filter((t) => t.path !== 'light' && !t.design);
  const capped = []; const taken = {};
  const ready = open.filter((t) => t.path === 'light' || t.design).filter((t) => {
    if (!t.area) return true; const cap = areaByName(t.area)?.maxParallel ?? 2; taken[t.area] = taken[t.area] ?? running(t.area);
    if (taken[t.area] >= cap) { capped.push(t); return false; } taken[t.area]++; return true;
  });
  if (needDesign.length) out.push(`DESIGN batch (one tech-lead run; one D-NNN per story, per task at tier 2): ${ids(needDesign)}`);
  each('START', ready.slice(0, Math.max(free * 2, 2)), (t) => `t${t.tier} ${t.path} → ${who(t)} (${model(t)})`);
  if (capped.length) out.push(`Waiting for their area (maxParallel): ${capped.slice(0, 5).map((t) => `${t.id}@${t.area}`).join(' ')}`);
  if (ready.length > Math.max(free * 2, 2)) out.push(`(+${ready.length - Math.max(free * 2, 2)} more ready)`);
  const blocked = todo.filter((t) => unmet(t).length);
  if (blocked.length) out.push(`Blocked (${blocked.length}): ${blocked.slice(0, 5).map((t) => `${t.id}←${unmet(t).join('+')}`).join(' ')}`);
  if (out.length === 1) out.push('Nothing to start: all work is running, done, or waiting for the owner.');
  console.log(out.join('\n'));
};

// ---------------------------------------------------------------- cost: where the tokens went (one method: agent stop --tokens)
// Runs = the rows `agent stop` writes. A correction row (`agent book`, D-074 R3) names a run by its agent and stop
// time (`run`); the newest correction of a run sets its tokens, and the run keeps its own time, role and task. This is
// the only reader of agents.jsonl: every count goes through it.
// A correction with `lost` (agent book --lost) marks the count as gone: the run stays uncounted, its name may start again.
function agentRuns() {
  const rows = readJsonl(path.join(LOGS, 'agents.jsonl'));
  const fix = new Map(); for (const r of rows) if (r.correction) fix.set(`${r.name}@${r.run}`, r);
  return rows.filter((r) => !r.correction).map((r) => { const f = fix.get(`${r.name}@${r.at}`); return f ? { ...r, tokens: f.tokens, lost: f.lost } : r; });
}
// Why `agent start <name>` must wait: the newest run of the name (with its newest correction) has no token count and no
// lost mark. agents.jsonl that cannot be read refuses the start (never "no runs, so fine"). A first run passes.
function lastRunUnbooked(name) {
  let runs; try { runs = agentRuns(); } catch (e) { return `${name}: state/logs/agents.jsonl cannot be read (${e.message}): the start is refused until it is repaired (D-085)`; }
  const last = runs.filter((r) => sameAgent(r.name, name)).reduce((a, r) => (!a || r.at >= a.at ? r : a), null);
  if (!last || last.tokens || last.lost) return null;
  const at = new Date(last.at).toISOString();
  return `${name}: its last run (stopped ${at}${last.task ? ` on ${last.task}` : ''}) has no token count: agent book ${name} --run ${at} --tokens N --by coordinator first, or --lost "<reason>" when the count is truly gone (D-085)`;
}
// agent book <name> --run <stop time> --tokens N --by coordinator: book the token count of a run stopped without one
// (or correct one). Append-only; the run is named by its stop time as ISO 8601 UTC (2026-12-07T19:10:05.123Z) or to
// the minute (2026-12-07T19:10Z, or "2026-12-07 19:10" as notes print it) when one run of the agent fits.
function bookRun(name, opt) {
  const use = 'agent book <name> --run <stop time, ISO 8601 UTC> --tokens N | --lost "<reason>" --by coordinator';
  if (opt.by !== 'coordinator') die(`booking run tokens is the coordinator's: ${use}`);
  const lost = opt.lost !== undefined;
  if (lost && (opt.lost === true || !String(opt.lost).trim())) die(`--lost needs the reason the count is gone: ${use}`);
  if (lost && opt.tokens !== undefined) die(`--tokens or --lost, not both: ${use}`);
  if (!name || !opt.run || opt.run === true || (!lost && (!opt.tokens || opt.tokens === true))) die(use);
  const raw = lost ? '' : String(opt.tokens).replace(/[,_]/g, ''); if (!lost && !/^[1-9]\d*$/.test(raw)) die(`--tokens ${opt.tokens}: a whole number above 0`);
  const when = String(opt.run).trim(); const exact = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(when);
  const minute = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d)Z?$/.exec(when);
  if (!exact && !minute) die(`--run ${when}: the run's stop time as ISO 8601 UTC (as agents.jsonl "at"), e.g. 2026-12-07T19:10:05.123Z`);
  const mine = readJsonl(path.join(LOGS, 'agents.jsonl')).filter((r) => !r.correction && r.name === name);
  const hits = exact ? mine.filter((r) => r.at === Date.parse(when)) : mine.filter((r) => stamp(r.at) === `${minute[1]} ${minute[2]}`);
  if (!hits.length) die(`no run of ${name} stopped at ${when} (agents.jsonl); its runs: ${mine.slice(-5).map((r) => new Date(r.at).toISOString()).join(', ') || 'none'}`);
  if (hits.length > 1) die(`${hits.length} runs of ${name} stopped in ${when}: give the exact time (${hits.map((r) => new Date(r.at).toISOString()).join(', ')})`);
  const run = hits[0];
  if (lost) {
    appendLog('agents', { correction: true, name, run: run.at, lost: String(opt.lost).trim(), by: opt.by });
    return console.log(`marked the count of ${name}'s run stopped ${new Date(run.at).toISOString()} as lost (it stays uncounted in cost; ${name} may start again)`);
  }
  appendLog('agents', { correction: true, name, run: run.at, tokens: Number(raw), by: opt.by });
  console.log(`booked ${Number(raw)} tokens on ${name}'s run stopped ${new Date(run.at).toISOString()}${run.task ? ` (${run.task})` : ''}${run.tokens ? `, was ${run.tokens}` : ', was uncounted'}`);
}
function uncounted(w) {
  const runs = agentRuns().filter(w.has);
  const without = runs.filter((r) => !r.tokens).length;
  return { runs: runs.length, without, pct: runs.length ? Math.round((100 * without) / runs.length) : 0 };
}
C.cost = ({ opt }) => {
  const w = windowOf(opt, 7);
  const runs = agentRuns().filter(w.has); const counted = runs.filter((r) => r.tokens);
  const landed = readJsonl(path.join(LOGS, 'landings.jsonl')).filter((r) => w.has(r) && r.ok).length;
  const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : `${Math.round(n / 1000)}k`); const total = counted.reduce((a, r) => a + r.tokens, 0);
  const u = uncounted(w);
  console.log(`${w.label}: ${runs.length} agent runs (${u.without} without a token count = ${u.pct}%${u.pct > 5 ? ', OVER the 5% target' : ''}) · ${k(total)} tokens · ${landed} landings${landed ? ` · ${k(total / landed)} per landing` : ''}`);
  const group = (key, label, top = 99) => {
    const g = {}; for (const r of counted) { const v = r[key] || '-'; g[v] = g[v] || { n: 0, t: 0 }; g[v].n++; g[v].t += r.tokens; }
    const rows = Object.entries(g).sort((a, b) => b[1].t - a[1].t).slice(0, top);
    if (rows.length) console.log(`${label}: ${rows.map(([v, x]) => `${v} ${k(x.t)} (${x.n} runs, ${k(x.t / x.n)} avg)`).join(' · ')}`);
  };
  group('role', 'By role'); group('model', 'By model'); group('task', 'Top tasks', 5);
};

// ---------------------------------------------------------------- memory: start context, brief, capped search
// Three layers (rules §2): always loaded (budgeted here) · by id (task show) · archive (find only).
const cardsDoc = () => (fs.existsSync(P('config', 'cards.json')) ? JSON.parse(fs.readFileSync(P('config', 'cards.json'), 'utf8')) : {});
const ruleCards = () => cardsLib.load(cardsDoc());
function startFiles(role) {
  const seen = [];
  const add = (rel) => {
    if (seen.includes(rel) || !fs.existsSync(P(rel))) return; seen.push(rel);
    for (const m of fs.readFileSync(P(rel), 'utf8').matchAll(/^@(\S+)\s*$/gm)) add(path.posix.join(path.posix.dirname(rel), m[1]));
  };
  add('CLAUDE.md'); add(`.claude/agents/${role}.md`); add('tracking/lessons.md');
  if (role === 'coordinator') { add('state/STATE.md'); add('.claude/commands/team-start.md'); }
  return seen.map((f) => ({ f, bytes: fs.statSync(P(f)).size }));
}
const roles = () => (fs.existsSync(P('.claude', 'agents')) ? fs.readdirSync(P('.claude', 'agents')) : []).filter((n) => n.endsWith('.md')).map((n) => n.slice(0, -3));
const ctxBudget = (role) => { const b = cfg.budgets.startContextKB || {}; return (b[role] ?? b.default ?? 20) * 1024; };
function memoryIssues() {
  const issues = []; const b = cfg.budgets;
  for (const r of roles()) {
    const total = startFiles(r).reduce((s, x) => s + x.bytes, 0);
    if (total > ctxBudget(r)) issues.push(`${r} reads ${(total / 1024).toFixed(1)} KB at start > ${ctxBudget(r) / 1024} KB: replace text instead of adding (team context --role ${r})`);
  }
  const caps = [['state/BRIEF.md', b.briefLines ?? 60, 'condense it at the roll-up'], ['research/raw-log.md', b.rawLogLines ?? 150, 'roll-up: move concluded rows to archive/raw-log.md'],
    ['tracking/retro-inbox.md', b.retroInboxLines ?? 40, 'hold the retro'], ['tracking/integration-debt.md', b.integrationDebtLines ?? 40, 'move closed rows to archive/']];
  for (const [f, k, fix] of caps) { const n = lines(P(f)); if (n > k) issues.push(`${f} ${n} lines > ${k}: ${fix}`); }
  if (!fs.existsSync(P('state', 'BRIEF.md'))) issues.push('state/BRIEF.md missing: every agent needs the one-page picture');
  else { const m = /^Last roll-up: (\d{4}-\d{2}-\d{2})/m.exec(fs.readFileSync(P('state', 'BRIEF.md'), 'utf8'));
    const days = m ? (Date.now() - Date.parse(m[1])) / (24 * 60 * MIN) : Infinity;
    if (days > (b.rollupEveryDays ?? 7)) issues.push(`roll-up due (${m ? Math.floor(days) + ' days since ' + m[1] : 'no "Last roll-up:" line'}): run /team-rollup`); }
  const ep = P('tracking', 'epics');
  for (const n of fs.existsSync(ep) ? fs.readdirSync(ep).filter((x) => x.endsWith('.md')) : []) { const k = lines(path.join(ep, n)); if (k > (b.epicLines ?? 200)) issues.push(`epics/${n} ${k} lines > ${b.epicLines ?? 200}: split the epic`); }
  issues.push(...cardsLib.problems(cardsDoc(), (f) => fs.existsSync(P(f)), (f) => lines(P(f))));
  return issues;
}
C.context = ({ opt }) => {
  const rs = opt.role ? [opt.role] : roles();
  for (const r of rs) {
    const fsz = startFiles(r); const total = fsz.reduce((s, x) => s + x.bytes, 0);
    console.log(`${r.padEnd(14)} ${(total / 1024).toFixed(1).padStart(5)} KB ≈${String(Math.round(total / 4)).padStart(6)} tokens  budget ${ctxBudget(r) / 1024} KB${total > ctxBudget(r) ? '  OVER' : ''}`);
    if (opt.role) fsz.sort((a, c) => c.bytes - a.bytes).forEach((x) => console.log(`  ${String(x.bytes).padStart(6)}  ${x.f}`));
    const warm = cardsLib.forRole(r, ruleCards()).filter((c) => fs.existsSync(P(c.file)));
    if (warm.length) console.log(`  + warm, read on every run: ${warm.map((c) => `${c.file} ${fs.statSync(P(c.file)).size} B`).join(' · ')}`);
  }
};
C.find = ({ pos, opt }) => {
  const term = [...pos, ...(opt._rest || [])].join(' '); if (!term) die('find <text> [--in live|archive] [--max N] [-- <text>]');
  const max = Number(opt.max || 20); const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const live = ['state/BRIEF.md', 'state/STATE.md', 'north-star.md', 'tracking', 'research/raw-log.md'];
  const where = opt.in === 'live' ? live : opt.in === 'archive' ? ['archive'] : [...live, 'archive'];
  const files = []; const walk = (rel) => {
    const p = P(rel); if (!fs.existsSync(p)) return;
    if (fs.statSync(p).isDirectory()) fs.readdirSync(p).sort().reverse().forEach((n) => walk(path.posix.join(rel, n)));
    else if (/\.(md|jsonl)$/.test(rel)) files.push(rel);
  };
  where.forEach(walk);
  let hits = 0;
  for (const f of files) {
    fs.readFileSync(P(f), 'utf8').split('\n').forEach((l, i) => {
      if (!re.test(l)) return; hits++;
      if (hits <= max) console.log(`${f}:${i + 1}: ${l.trim().slice(0, 160)}`);
    });
  }
  console.log(hits > max ? `(${hits - max} more: narrow the text or use --max)` : hits ? `(${hits} hit${hits > 1 ? 's' : ''})` : '(no hits)');
};

// ---------------------------------------------------------------- wait: by PID or the store, bounded (never pgrep -f)
// Loops like `while pgrep -f x` matched their own command line and ran for hours (lessons 2026-12-05).
C.wait = ({ opt }) => {
  const pids = opt.pid && opt.pid !== true ? String(opt.pid).split(',').map(Number) : [];
  if (pids.some((p) => !Number.isInteger(p) || p <= 0) || (!pids.length && (!opt.agent || opt.agent === true))) die('wait --pid N[,M] | --agent NAME [--timeout MIN]');
  const timeout = Number(opt.timeout || 60) * MIN; const t0 = Date.now(); const poll = Number(process.env.TEAM_WAIT_POLL_MS || 5000);
  const busy = () => pids.some(pidAlive) || (opt.agent && opt.agent !== true && !!store.read().agents[opt.agent]);
  while (busy()) { if (Date.now() - t0 > timeout) die(`wait timed out after ${opt.timeout || 60} min`, 4); store.sleep(poll); }
  console.log(`done after ${Math.round((Date.now() - t0) / 1000)}s`);
};

// ---------------------------------------------------------------- main
const [cmd, ...rest] = process.argv.slice(2);
try {
  const own = rest.includes('--') ? rest.slice(0, rest.indexOf('--')) : rest; // after --: the slot command's own args
  if (helpAsked(cmd, own)) {
    console.log(helpFor(cmd));
    const lost = cmd === 'note' ? noteHelpLoses(rest, own) : [];
    if (lost.length) die(`note: ${HELP_FLAGS.join('/')} given, so nothing was written (${lost.join('; ')}). Drop it to write the note`, 2);
  } else (C[cmd] || C.help)(parse(rest));
} catch (e) {
  if (!(e instanceof TeamError)) throw e;
  console.error(`team: ${e.message}`); process.exit(e.code);
}

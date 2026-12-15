// Merge guard (D-101 item 4, retro R9): the hooks know no agent, so "a copy you do not hold" cannot be judged here.
// Allow-list instead: a raw `git merge` (except --abort/--continue/--quit) or `git pull` whose directory is under the
// pool root is blocked, naming `team merge-main` (claim holder, its task, its branch). The directory is the hook's cwd,
// moved by `cd X` and overridden by `git -C X`, per shell segment (; && || | & newline, and `sh -c "..."`). A
// directory that cannot be resolved (a $VAR, a `~user`, a command substitution) is blocked when the command names the
// pool root. Pool root = config/team.json pool.dir on the planning root, as written and as its real path; config
// unreadable or pool.dir missing = every merge/pull is blocked with the reason (never pass unknown). Other git
// commands (fetch, rebase, commit, merge-base) and git run by the tool itself are untouched.
// T-479: the repository git works on is also moved by --git-dir/--work-tree (either form) and GIT_DIR/GIT_WORK_TREE
// (on the command, or exported/assigned earlier in the command); any of those under the pool root blocks. `eval ...`
// and `xargs [opts] git ...` are read as the command they run. An alias resolves to its value: from `-c alias.X=...`,
// from `git config alias.X ...` earlier in the command, or from the git config of the folder git runs in (looked up
// only for a subcommand that is not a git builtin); a `!` alias is read as the shell command it runs.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const HINT = 'merge latest main with `team merge-main T-NNN --wc <your copy> --by <you>` (node tools/team.mjs; claim holder, its task, its branch)';
const EXITS = ['--abort', '--continue', '--quit'];

export function poolRoots(root) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'team.json'), 'utf8')); } catch { return { error: 'config/team.json cannot be read' }; }
  const dir = cfg?.pool?.dir;
  if (typeof dir !== 'string' || !dir.trim()) return { error: 'config/team.json has no pool.dir' };
  const p = path.resolve(root, dir); let real = p; try { real = fs.realpathSync(p); } catch {}
  return { roots: [...new Set([p, real])] };
}

// Shell segments, each a list of words (quotes removed; `unsafe` marks a word holding $, ` or a leading ~).
// Approximate on purpose: no expansion; anything we cannot read as a plain path is "unresolvable".
export function segments(command) {
  const segs = []; let words = []; let w = null; let q = ''; const cmd = String(command);
  const endWord = () => { if (w !== null) words.push(w); w = null; };
  const endSeg = () => { endWord(); if (words.length) segs.push(words); words = []; };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q === "'") { if (ch === "'") q = ''; else w.text += ch; continue; }
    if (q === '"') {
      if (ch === '"') q = '';
      else if (ch === '\\' && /["\\$`]/.test(cmd[i + 1] || '')) w.text += cmd[++i];
      else { if (ch === '$' || ch === '`') w.unsafe = true; w.text += ch; }
      continue;
    }
    if (ch === "'" || ch === '"') { if (w === null) w = { text: '', unsafe: false }; q = ch; continue; }
    if (ch === '\\') { if (w === null) w = { text: '', unsafe: false }; w.text += cmd[++i] ?? ''; continue; }
    if (ch === '\n' || ch === ';' || ch === '&' || ch === '|' || ch === '(' || ch === ')' || ch === '{' && w === null || ch === '}' && w === null) { endSeg(); continue; }
    if (/\s/.test(ch)) { endWord(); continue; }
    if (w === null) w = { text: '', unsafe: false };
    if (ch === '$' || ch === '`' || (ch === '~' && w.text === '')) w.unsafe = true;
    w.text += ch;
  }
  endSeg();
  return segs;
}

const PREFIX = new Set(['env', 'command', 'builtin', 'exec', 'nohup', 'time', 'sudo', 'nice', 'then', 'do', 'else', '!']);
const GIT_ARG_OPTS = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix']);
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const GIT_ENV = ['GIT_DIR', 'GIT_WORK_TREE'];
const isGit = (t) => t === 'git' || t.endsWith('/git');
const SHELLS = /(^|\/)(ba|z|da|k)?sh$/;
const EXPORTS = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
// xargs options that take the next word as their value (GNU and BSD)
const XARGS_VALUE = new Set(['-I', '-n', '-L', '-P', '-d', '-E', '-s', '-a', '-R', '-S', '-J', '--max-args', '--max-lines', '--max-procs', '--delimiter', '--eof', '--max-chars', '--arg-file', '--replace', '--process-slot-var']);
// git builtins: an alias never shadows one, so no config lookup for these
const BUILTINS = new Set(['add', 'am', 'apply', 'archive', 'bisect', 'blame', 'branch', 'bundle', 'cat-file', 'check-ignore', 'checkout', 'cherry', 'cherry-pick',
  'clean', 'clone', 'commit', 'config', 'describe', 'diff', 'difftool', 'fetch', 'for-each-ref', 'format-patch', 'fsck', 'gc', 'grep', 'help', 'init', 'log',
  'ls-files', 'ls-remote', 'ls-tree', 'merge', 'merge-base', 'merge-file', 'merge-tree', 'mv', 'notes', 'pull', 'push', 'range-diff', 'rebase', 'reflog', 'remote',
  'reset', 'restore', 'rev-list', 'rev-parse', 'revert', 'rm', 'shortlog', 'show', 'show-ref', 'sparse-checkout', 'stash', 'status', 'submodule', 'switch',
  'symbolic-ref', 'tag', 'update-index', 'update-ref', 'var', 'version', 'worktree', 'whatchanged', 'write-tree', 'hash-object', 'count-objects', 'name-rev']);
const MAX_DEPTH = 8;

function configAlias(dir, name) {
  try {
    const r = spawnSync('git', ['-C', dir, 'config', '--get', `alias.${name}`], { encoding: 'utf8', timeout: 3000 });
    return r.status === 0 ? r.stdout.trim() : null;
  } catch { return null; }
}

// The reason to block, or null. cwd: the hook's working directory; root: the planning root (config).
export function checkMerge(command, cwd, root) {
  const raw = String(command);
  if (!/\b(merge|pull|git)\b/.test(raw)) return null; // fast path: nothing to judge
  const pool = poolRoots(root);
  const rel = (r) => { const x = path.relative(cwd, r.roots[0]); return x && !x.startsWith('..') ? x : null; };
  const names = (r) => r.roots.some((p) => raw.includes(p)) || (rel(r) !== null && raw.includes(rel(r)));
  const under = (dir, r) => {
    let real = dir; try { real = fs.realpathSync(dir); } catch {}
    return r.roots.some((p) => [dir, real].some((d) => d === p || d.startsWith(p + path.sep)));
  };
  // a path word against a base folder: null = cannot be resolved
  const resolve = (word, base) => (!word || word.unsafe || base === null && !path.isAbsolute(word.text) ? null : path.resolve(base ?? '/', word.text));
  let found = null;
  const aliases = new Map(); // name -> value, from `git config alias.X V` earlier in the command
  // judge one command (words) run in dir with the exported git env; depth guards alias/eval loops
  const judge = (w0, st, depth) => {
    if (found || depth > MAX_DEPTH) return;
    let i = 0; const local = {};
    while (i < w0.length && (PREFIX.has(w0[i].text) || ASSIGN.test(w0[i].text))) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(w0[i].text);
      if (m && GIT_ENV.includes(m[1])) local[m[1]] = { text: m[2], unsafe: w0[i].unsafe };
      i++;
    }
    if (w0[i]?.text === 'timeout') { i++; while (i < w0.length && w0[i].text.startsWith('-')) i++; i++; }
    const w = w0.slice(i);
    if (!w.length) { Object.assign(st.env, local); return; } // a bare assignment persists for the later segments
    const head = w[0].text;
    if (EXPORTS.has(head)) {
      for (const x of w.slice(1)) { const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(x.text); if (m && GIT_ENV.includes(m[1])) st.env[m[1]] = { text: m[2], unsafe: x.unsafe }; }
      return;
    }
    if (head === 'unset') { for (const x of w.slice(1)) delete st.env[x.text]; return; }
    if (head === 'cd' || head === 'pushd') {
      const arg = w.slice(1).find((x) => !x.text.startsWith('-') || x.text === '-');
      if (!arg) { st.dir = process.env.HOME || null; return; }
      st.dir = arg.text === '-' ? null : resolve(arg, st.dir);
      return;
    }
    if (head === 'eval') { walk(w.slice(1).map((x) => x.text).join(' '), st, depth + 1); return; }
    if (head === 'xargs' || head.endsWith('/xargs')) {
      let k = 1;
      while (k < w.length && w[k].text.startsWith('-')) { k += XARGS_VALUE.has(w[k].text) ? 2 : 1; }
      judge(w.slice(k), { ...st, env: { ...st.env } }, depth + 1); return;
    }
    if (SHELLS.test(head)) { const k = w.findIndex((x) => /^-[a-z]*c[a-z]*$/.test(x.text)); if (k > 0 && w[k + 1]) walk(w[k + 1].text, { dir: st.dir, env: { ...st.env } }, depth + 1); return; }
    if (!isGit(head)) return;
    const env = { ...st.env, ...local };
    let gdir = st.dir; let gitDir = env.GIT_DIR ?? null; let workTree = env.GIT_WORK_TREE ?? null; const cAlias = new Map(); let j = 1;
    for (; j < w.length; j++) {
      const t = w[j].text;
      if (t === '-C') { gdir = resolve(w[++j], gdir); continue; }
      const eq = /^--(git-dir|work-tree)=(.*)$/s.exec(t);
      if (eq) { const v = { text: eq[2], unsafe: w[j].unsafe }; if (eq[1] === 'git-dir') gitDir = v; else workTree = v; continue; }
      if (t === '--git-dir' || t === '--work-tree') { const v = w[++j] || { text: '', unsafe: true }; if (t === '--git-dir') gitDir = v; else workTree = v; continue; }
      if (t === '-c') { const a = /^alias\.([^=]+)=(.*)$/s.exec(w[j + 1]?.text || ''); if (a) cAlias.set(a[1], a[2]); j++; continue; }
      if (GIT_ARG_OPTS.has(t)) { j++; continue; }
      if (t.startsWith('-')) continue;
      break;
    }
    // every folder that decides which repository git works on; null = unresolvable
    const places = [gdir, ...[gitDir, workTree].filter(Boolean).map((v) => resolve(v, gdir))];
    const inPool = () => !pool.error && places.some((d) => d !== null && under(d, pool));
    let sub = w[j]?.text; const rest = w.slice(j + 1);
    if (sub === 'config') {
      const a = w.slice(j + 1).filter((x) => !x.text.startsWith('-'));
      const m = /^alias\.(.+)$/.exec(a[0]?.text || ''); if (m && a[1]) aliases.set(m[1], a[1].text);
      return;
    }
    if (sub && sub !== 'merge' && sub !== 'pull') {
      let val = cAlias.get(sub) ?? aliases.get(sub) ?? null;
      if (val === null && !BUILTINS.has(sub) && inPool()) { const d = places.find((x) => x !== null && under(x, pool)); val = configAlias(d, sub); }
      if (val === null || !val.trim()) return;
      if (val.startsWith('!')) { walk(val.slice(1), { dir: gdir, env }, depth + 1); return; }
      // the alias value replaces the subcommand: judge `git <the same options> <value> <rest>` again
      const valWords = segments(val)[0] || [];
      judge([...w0.slice(0, i), ...w.slice(0, j), ...valWords, ...rest], { dir: st.dir, env: st.env }, depth + 1);
      return;
    }
    if (sub !== 'merge' && sub !== 'pull') return;
    const args = rest.map((x) => x.text);
    if (sub === 'merge' && args.some((x) => EXITS.includes(x))) return;
    if (pool.error) { found = `pool root unknown (${pool.error}): git ${sub} is blocked until the coordinator sets pool.dir; ${HINT}`; return; }
    if (places.some((d) => d === null)) { if (names(pool)) found = `git ${sub} in a folder that cannot be resolved while the command names the pool (${pool.roots[0]}): ${HINT}`; return; }
    const hit = places.find((d) => under(d, pool));
    if (hit) found = `raw git ${sub} in a pool copy (${hit}) is blocked (D-101, R9: merges into another agent's copy): ${HINT}`;
  };
  const walk = (cmd, st, depth) => { for (const seg of segments(cmd)) { judge(seg, st, depth); if (found) return; } };
  walk(raw, { dir: cwd, env: {} }, 0);
  return found;
}

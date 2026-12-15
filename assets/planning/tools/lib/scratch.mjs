// Scratch-root allow-list (D-074 R1): every path under the scratch root must have an agent name as its first
// segment; the bare root passes. One rule for the Bash guard, the Write/Edit path hook and doctor.
// Root = config/team.json `scratchRoot` (one glob, `*` = within one path segment, ends `/scratchpad`); no second
// definition. Agent names = dev1..dev<developers> + the role keys of `models` (except `developer`), case-sensitive.
// Config unreadable or key missing: the root is unknown, so every path with a `/scratchpad` segment is blocked.
import fs from 'node:fs';
import path from 'node:path';
import { ROLES } from './roles.mjs';

const STOP = `\\s'"<>|;&()\`=,`; // characters that end a path token in a shell command
const esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const segRe = (seg) => esc(seg).replace(/\*/g, `[^/${STOP}]+`);
// The root as a regex; between its segments `//` and `/./` are the same folder to the shell (T-271).
const rootRe = (pattern) => pattern.split('/').map(segRe).join('/(?:\\.?/)*');

export function names(cfg) {
  const n = Number(cfg.developers) || 0;
  return [...Array.from({ length: n }, (_, i) => `dev${i + 1}`), ...Object.keys(cfg.models || {}).filter((k) => k !== 'developer')];
}

// { pattern, names } or { error } (the reason to block with)
export function rule(root) {
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(path.join(root, 'config', 'team.json'), 'utf8')); } catch { return { error: 'config/team.json cannot be read' }; }
  const p = cfg.scratchRoot;
  if (p === undefined) return { error: 'config/team.json has no scratchRoot', missing: true };
  if (typeof p !== 'string') return { error: 'config/team.json scratchRoot is not a string' };
  if (!p.startsWith('/') || !p.endsWith('/scratchpad') || p.includes('/./') || p.includes('/../') || p.includes('//'))
    return { error: `config/team.json scratchRoot "${p}" must be an absolute glob ending /scratchpad` };
  // the pool (D-085 item 4): config pool.dir resolved on the planning root, as written and as its real path
  const pool = path.resolve(root, cfg.pool?.dir || 'pool'); let real = pool; try { real = fs.realpathSync(pool); } catch {}
  return { pattern: p, names: names(cfg), pools: [...new Set([pool, real])], copies: (cfg.pool?.copies || []).map(String) };
}

const unknown = (r) => `scratch root unknown (${r.error}): paths under a /scratchpad folder are blocked until the coordinator sets it`;
const slip = (p, r) => `scratch root: ${p} is not inside an agent folder; write only under <scratch root>/<your name>/ (rules/shared.md §2 disk hygiene; allowed first segments: ${r.names.join(', ')})`;

// One absolute path: reason or null. The path is normalised (./, //, ..) before the first-segment test.
export function checkPath(p, r) {
  const n = path.posix.normalize(String(p));
  if (r.error) return /\/scratchpad(\/|$)/.test(n) ? unknown(r) : null;
  const m = new RegExp(`^${rootRe(r.pattern)}(?=/|$)`).exec(n);
  if (!m) return null;
  const first = n.slice(m[0].length).split('/').filter(Boolean)[0];
  if (first === undefined || r.names.includes(first)) return null;
  return slip(p, r);
}

// The words of a shell command as the shell joins them: quotes removed, so "$R/"x and '$R'/x are one path (T-271).
// Approximate on purpose (no expansion); the raw text is checked as well, so a quote never hides a path.
export function shellWords(command) {
  const out = []; let w = ''; let q = ''; const cmd = String(command);
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (q === "'") { if (ch === "'") q = ''; else w += ch; continue; }
    if (q === '"') { if (ch === '"') q = ''; else if (ch === '\\' && /["\\$`]/.test(cmd[i + 1] || '')) w += cmd[++i]; else w += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; continue; }
    if (ch === '\\') { w += cmd[++i] ?? ''; continue; }
    if (/\s/.test(ch)) { if (w) out.push(w); w = ''; continue; }
    w += ch;
  }
  if (w) out.push(w);
  return out;
}

// Every path token of a shell command that reaches a scratch folder (case kept: Dev1 is not dev1): in the raw text
// and in each shell-joined word.
export function checkCommand(command, r) {
  const head = r.error ? `[^${STOP}]*/scratchpad` : rootRe(r.pattern);
  const re = new RegExp(`${head}(?=[/${STOP}]|$)[^${STOP}]*`, 'g');
  for (const text of [String(command), ...shellWords(command)]) {
    for (const m of text.matchAll(re)) { const why = checkPath(m[0], r); if (why) return why; }
  }
  return null;
}

// doctor: entries of every root on disk that are not agent folders. Lists, never deletes.
// The root glob is machine-wide: every project on this machine shares it, and a root cannot be traced to its
// project. So doctor judges names, not roots: a `dev<N>` folder beyond this project's count is another team's
// agent folder and is not listed (the guards still refuse it to this project's agents); so is a folder named after a
// playbook role (lib/roles.mjs) this project lacks. Only folders: a file under any of these names is listed (T-271).
// Everything else outside the allow-list is listed.
const FOREIGN_AGENT = /^dev[1-9]\d*$/;
const agentFolder = (e, r, d) => (r.names.includes(e) || FOREIGN_AGENT.test(e) || ROLES.includes(e)) && isDir(path.join(d, e));
export function strays(r) {
  const out = [];
  for (const d of roots(r)) { let list = []; try { list = fs.readdirSync(d); } catch {} for (const e of list.sort()) if (!agentFolder(e, r, d)) out.push({ root: d, entry: e }); }
  return out;
}
// Every root folder on disk that the pattern matches (doctor: strays, and an agent's scratch activity, T-322).
export function roots(r) {
  if (r.error) return [];
  let dirs = ['/'];
  for (const seg of r.pattern.split('/').filter(Boolean)) {
    const re = new RegExp(`^${segRe(seg)}$`); const next = [];
    for (const d of dirs) {
      if (!seg.includes('*')) { const c = path.join(d, seg); if (isDir(c)) next.push(c); continue; }
      let list = []; try { list = fs.readdirSync(d); } catch {}
      for (const e of list) if (re.test(e) && isDir(path.join(d, e))) next.push(path.join(d, e));
    }
    dirs = next;
  }
  return dirs;
}
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }

// ---------------------------------------------------------------- scratch scripts take the copy path (D-085 item 4)
// A scratch script that names a pool copy edits whatever copy it names, whoever holds it (the wc-2 case). Such a
// script takes the copy as $1 or $TEAM_WC (team slot sets it). This guards against accidents, not against hiding a
// path: the store claim and team handoff's area check stay the gate.
export const SCRIPT_MAX = 256 * 1024;
const COPY_WORD = '(?![A-Za-z0-9_.-])';
// The reason a text names a pool copy, or null: the pool folder followed by a copy name, or cd / -C / --manifest-path
// with an argument that has a wc-<n> segment. A copy named only in a comment without those passes.
export function namesCopy(text, r) {
  const t = String(text);
  const names = (r.copies || []).length ? r.copies.map(esc).join('|') : 'wc-\\d+';
  for (const pool of r.pools || []) {
    const m = new RegExp(`${esc(pool)}/+(${names})${COPY_WORD}`).exec(t);
    if (m) return `names the pool copy ${m[1]} (${pool}/${m[1]})`;
  }
  // an absolute path is judged by the pool folder above (another project's pool is not this one's); a relative one
  // cannot be resolved, so its wc-<n> segment decides
  for (const m of t.matchAll(/(?:^|[\s;&|(])(cd|-C|--manifest-path)(?:\s+|=)["']?([^\s"';&|)]+)/gm)) {
    const seg = m[2].startsWith('/') ? null : m[2].split('/').find((x) => /^wc-\d+$/.test(x));
    if (seg) return `names the copy ${seg} (${m[1]} ${m[2]})`;
  }
  return null;
}
const isUnder = (p, r) => new RegExp(`^${rootRe(r.pattern)}/`).test(path.posix.normalize(p));
const RUNNERS = new Set(['sh', 'bash', 'node', 'python3']);
// The script operands a command runs: per simple command (split on ; && || | and new lines), the first word after
// VAR=value words, or the first non-flag operand of sh/bash/node/python3 (any path to them). Approximate on purpose.
export function scriptsRun(command) {
  const out = [];
  for (const part of String(command).split(/&&|\|\||[;|\n]/)) {
    const ws = shellWords(part); let i = 0;
    while (i < ws.length && /^[A-Za-z_]\w*=/.test(ws[i])) i++;
    const first = ws[i]; if (!first) continue;
    if (RUNNERS.has(path.posix.basename(first))) { const op = ws.slice(i + 1).find((w) => !w.startsWith('-')); if (op) out.push(op); } else out.push(first);
  }
  return out;
}
// The Bash guard's rule: running a file under the scratch root that names a copy is refused; a file that is too big
// or cannot be read is refused with the reason; a file that does not exist passes (the shell fails it).
export function checkScripts(command, r) {
  if (r.error) return null; // the scratch-path check already blocks every /scratchpad path
  for (const f of scriptsRun(command)) {
    if (!path.isAbsolute(f) || !isUnder(f, r)) continue;
    const how = `a scratch script takes the copy as $1 or $TEAM_WC (team slot sets it), never a literal copy path (D-085)`;
    let st; try { st = fs.statSync(f); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; return `scratch script ${f} cannot be read (${e.code}): ${how}`; }
    if (!st.isFile()) continue;
    if (st.size > SCRIPT_MAX) return `scratch script ${f} is over 256 KB (${Math.round(st.size / 1024)} KB), too large to check: split it; ${how}`;
    let text; try { text = fs.readFileSync(f, 'utf8'); } catch (e) { return `scratch script ${f} cannot be read (${e.code}): ${how}`; }
    const why = namesCopy(text, r); if (why) return `scratch script ${f} ${why}: ${how}`;
  }
  return null;
}
const SCRIPT_FILE = /\.(sh|bash|js|mjs|cjs|py)$/;
// doctor: script files (by extension or a #! line) in each agent folder (and one sub-folder down) of every root that name a copy. Lists, never deletes.
export function copyNamingFiles(r) {
  const out = [];
  const walk = (d, depth) => {
    let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (depth > 0 && !['.git', 'target', 'node_modules'].includes(e.name)) walk(f, depth - 1); continue; }
      if (!e.isFile()) continue;
      try {
        if (fs.statSync(f).size > SCRIPT_MAX) continue; const text = fs.readFileSync(f, 'utf8');
        if (!SCRIPT_FILE.test(e.name) && !text.startsWith('#!')) continue; // scripts only: test output quoting a path is not one
        const why = namesCopy(text, r); if (why) out.push({ file: f, why });
      } catch {}
    }
  };
  for (const root of roots(r)) for (const n of r.names) walk(path.join(root, n), 1);
  return out;
}

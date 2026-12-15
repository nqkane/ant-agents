#!/usr/bin/env node
// PreToolUse hook for Bash/PowerShell. Exit 2 = block (stderr goes back to the agent).
// Why: previous-project lessons 2026-11-14/15/20 — `npx <pkg>`, bare `npx tool` and `npm exec -- node` each silently
// downloaded and ran registry packages. Dependency adds need a security clearance:
//   append `# cleared:SEC-NNN` to the command; tracking/clearances/SEC-NNN.md must contain "Verdict: CLEAR".
// Scratch root (D-074 R1, 7 slips by 2026-12-07): every path under it needs an agent folder first (lib/scratch.mjs).
// A scratch script that names a pool copy is not run: it takes the copy as $1 or $TEAM_WC (D-085 item 4b).
// Raw git merge/pull in a pool copy is blocked; `team merge-main` is the way (D-101 item 4, lib/merge-guard.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as scratch from '../lib/scratch.mjs';
import { checkMerge } from '../lib/merge-guard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const ALWAYS = [
  [/(^|[\s;&|(])npx(?![\w-])(?!.*--no-install)/, 'npx downloads unknown packages. Use the repo scripts (npm run <script>) or `npx --no-install <tool>` for an installed binary.'],
  [/(^|[\s;&|(])npm (exec|x)(\s|$)/, '`npm exec` downloads missing packages. Run `node <script>` or `npm run <script>`.'],
  [/(^|[\s;&|(])(pnpm|yarn) dlx\b|(^|[\s;&|(])(bunx|uvx)\b|pipx run\b/, 'ad-hoc package runners are blocked; new tools need a security clearance.'],
  [/(curl|wget|iwr|invoke-webrequest)\b[^\n]*\|\s*(sh|bash|zsh|iex|invoke-expression|node|python)\b/, 'piping a download into a shell is blocked.'],
  [/git add\s+(?:[^|;&]*\s)?(-a|--all|-u|\.|\*)(\s|$)/, 'commit by path: `git add <paths>` (never -A, --all, -u, ".", "*").'],
  [/git commit\s+(?:[^|;&]*\s)?-[a-z]*a[a-z]*(\s|$)/, '`git commit -a` adds everything; stage by path.'],
  [/git push\s+(?:[^|;&]*\s)?(--force|-f\b|--force-with-lease|\+)/, 'force pushes are blocked.'],
  [/git push\s+[^|;&]*\b(main|head:main|head:refs\/heads\/main)(\s|$)/, 'main moves only through `node tools/team.mjs land`.'],
  [/(^|[\s;&|(!])pgrep\s+(?:[^|;&]*\s)?(-[a-z]*f[a-z]*|--full)(\s|$)/, '`pgrep -f` matches its own wait loop and never ends: wait with `node tools/team.mjs wait --pid N` or `--agent NAME`, or read `team status`.'],
];
// Checked on the text as typed (flags are case-sensitive: `pkill -F <pidfile>` is not -f). `pkill -f` matches the
// full command line: the pattern hits its own shell (`sh -c "... pkill -f x"`) and every agent whose command line
// names it (T-322, decisions 2026-12-07). Any flag group with f, --full, anywhere after pkill; through a path, a
// prefix (sudo, env, timeout) or quoted in `sh -c`.
const CASED = [
  [/(^|[\s;&|(!'"\/\\`])pkill\s+(?:[^|;&]*\s)?(-[A-Za-z0-9]*f[A-Za-z0-9]*|--full)(?=[\s'"`)]|$)/, '`pkill -f`/`--full` matches every command line that names the pattern (its own shell, other agents\' runs): stop a run by PID (`kill <pid>`), by exact name (`pkill -x <name>`), or by parent (`pkill -P <pid>`).'],
];
const NEEDS_CLEARANCE = [
  /(^|[\s;&|(])npm (i|install|add|update|up)\s+(?!-)\S/, /(^|[\s;&|(])(pnpm|yarn|bun) (add|install \S|update|up)\b/,
  /\bpip3? install\b/, /\buv (add|pip install)\b/, /\bpoetry add\b/, /\bgo (get|install)\b/, /\bcargo (add|install)\b/,
  /\bdocker (pull|run|build)\b/, /\bplaywright install\b/, /\bwinget install\b/, /\bchoco install\b/, /\bgit clone\s+https?:/,
];

export function check(command, root = ROOT, cwd = process.cwd()) {
  const c = ` ${String(command).toLowerCase().replace(/\.(cmd|exe|ps1)\b/g, '').replace(/[ \t]+/g, ' ')}`;
  for (const [re, why] of ALWAYS) if (re.test(c)) return why;
  const cased = ` ${String(command).replace(/[ \t]+/g, ' ')}`;
  for (const [re, why] of CASED) if (re.test(cased)) return why;
  if (NEEDS_CLEARANCE.some((re) => re.test(c))) {
    const m = /#\s*cleared:(sec-\d+)/.exec(c);
    if (!m) return 'installs/downloads need a security clearance. Ask the coordinator; then append `# cleared:SEC-NNN`.';
    const f = path.join(root, 'tracking', 'clearances', `${m[1].toUpperCase()}.md`);
    if (!fs.existsSync(f) || !/^Verdict: CLEAR\b/m.test(fs.readFileSync(f, 'utf8'))) return `${m[1].toUpperCase()} is missing or not "Verdict: CLEAR".`;
  }
  const r = scratch.rule(root);
  return scratch.checkCommand(command, r) || scratch.checkScripts(command, r) // the original text: names are case-sensitive
    || checkMerge(command, cwd, root);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input = ''; try { input = fs.readFileSync(0, 'utf8'); } catch {}
  let cmd = '', cwd = process.cwd();
  try { const j = JSON.parse(input); cmd = j.tool_input?.command || ''; if (typeof j.cwd === 'string' && path.isAbsolute(j.cwd)) cwd = j.cwd; } catch { process.exit(0); }
  const why = check(cmd, ROOT, cwd);
  if (why) { console.error(`guard: blocked. ${why} (rules/shared.md §6). If the match is only text you are writing, use the Write tool instead of a shell heredoc.`); process.exit(2); }
}

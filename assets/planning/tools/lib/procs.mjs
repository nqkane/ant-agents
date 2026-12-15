// Live processes in a working copy (D-098 item 4): a hand-off over a shell or build still running in the copy
// reported work that was not finished (two runs shared one copy, 2026-12-09). Read from /proc, never `pgrep -f`
// (it matches its own loop; lesson 2026-12-05). Linux only: without /proc the answer is null = "not checked".
// Known limit: a process started with its folder and its arguments elsewhere is not seen; this stops accidents.
import fs from 'node:fs';
import path from 'node:path';

const realOr = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
// inside per path component: /pool/wc-ab is not inside /pool/wc-a
const inside = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** One process from <procRoot>/<pid>: { pid, ppid, state, args, cwd } or null when it cannot be read (gone). */
function readProc(procRoot, pid) {
  const d = path.join(procRoot, String(pid));
  let stat; try { stat = fs.readFileSync(path.join(d, 'stat'), 'utf8'); } catch { return null; }
  // "pid (comm) S ppid ...": comm may hold spaces and parentheses, so read after the last ')'
  const rest = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
  let args = []; try { args = fs.readFileSync(path.join(d, 'cmdline'), 'utf8').split('\0').filter(Boolean); } catch { /* gone or kernel thread */ }
  let cwd = null; try { cwd = fs.readlinkSync(path.join(d, 'cwd')); } catch { /* not ours to read, or none: judged by args */ }
  return { pid, ppid: Number(rest[1]), state: rest[0], args, cwd };
}

/** Processes living in `copy`: cwd inside it, or an argument starting with its path (as given or real).
 *  Excludes `self` and its ancestors (ppid walk) and zombies. -> [{ pid, cmd }] | null (no procRoot). */
export function liveIn(copy, { procRoot = '/proc', self = process.pid } = {}) {
  if (!fs.existsSync(procRoot)) return null;
  const given = path.resolve(String(copy)); const real = realOr(given);
  const roots = [...new Set([given, real])];
  const procs = new Map();
  for (const n of fs.readdirSync(procRoot)) {
    if (!/^\d+$/.test(n)) continue;
    const p = readProc(procRoot, Number(n)); if (p) procs.set(p.pid, p);
  }
  const skip = new Set(); let cur = Number(self);
  while (Number.isInteger(cur) && cur > 0 && !skip.has(cur)) { skip.add(cur); cur = procs.get(cur)?.ppid; }
  const out = [];
  for (const p of procs.values()) {
    if (skip.has(p.pid) || p.state === 'Z') continue;
    const cwd = p.cwd && p.cwd.replace(/ \(deleted\)$/, '');
    const byCwd = cwd && path.isAbsolute(cwd) && roots.some((r) => inside(cwd, r));
    const byArg = p.args.some((a) => path.isAbsolute(a) && roots.some((r) => inside(path.normalize(a), r)));
    if (byCwd || byArg) out.push({ pid: p.pid, cmd: p.args.join(' ') });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

export const CMD_CHARS = 80;
/** "  pid 1234: <first 80 characters of the command>" */
export const procLine = (x) => `  pid ${x.pid}: ${x.cmd.length > CMD_CHARS ? `${x.cmd.slice(0, CMD_CHARS)}...` : x.cmd}`;

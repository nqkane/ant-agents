// Disk hygiene (previous-project lesson): leftover task folders, loose logs and per-batch copies of big test
// media grew unseen. Find them cheaply (never walking into node_modules, .git or links) and delete without following
// links: deleting through a node_modules junction removes the shared install it points to.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SKIP = new Set(['.git', 'node_modules']);

// Entries in the pool folder that are not configured copies.
export function poolOrphans(poolDir, copies) {
  if (!fs.existsSync(poolDir)) return [];
  return fs.readdirSync(poolDir).filter((n) => !copies.includes(n)).map((n) => path.join(poolDir, n));
}

// Files of at least minBytes under root, biggest first. Names are walked as bytes: a Linux name need not be UTF-8
// (a product test left one under pool/wc-1/target/tmp; T-334), and its decoded string (U+FFFD) names no file. The
// reported path is decoded for the message only. An entry that vanishes mid-walk is skipped, never fatal.
export function bigFiles(root, minBytes, skip = []) {
  const out = []; const skipAbs = new Set(skip.map((s) => path.resolve(s)));
  const SEP = Buffer.from(path.sep);
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true, encoding: 'buffer' }); } catch { return; }
    for (const e of ents) {
      const p = Buffer.concat([d, SEP, e.name]); const name = e.name.toString();
      if (e.isSymbolicLink() || SKIP.has(name) || skipAbs.has(path.resolve(p.toString()))) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        let size; try { size = fs.lstatSync(p).size; } catch { continue; }
        if (size >= minBytes) out.push({ file: p.toString(), size });
      }
    }
  };
  walk(Buffer.from(path.resolve(root)));
  return out.sort((a, b) => b.size - a.size);
}

// Remove p. lstat, not stat: a link (symlink or junction) is unlinked, never followed.
export function removeTree(p) {
  let st; try { st = fs.lstatSync(p); } catch { return; }
  if (st.isDirectory()) { for (const n of fs.readdirSync(p)) removeTree(path.join(p, n)); fs.rmdirSync(p); }
  else fs.unlinkSync(p);
}

// ---------------------------------------------------------------- disk use and target/ sizes (D-098 item 1)
// A number that cannot be read is null ("unknown"), never a throw and never a guess: no warning or refusal is
// raised from it, and the line that shows it says unknown.

/** The file system holding p (or its nearest existing parent): { totalBytes, freeBytes, usedPct } as df shows it
 *  (used / (used + available); the root reserve is neither). null fields when statfs fails. */
export function usage(p) {
  try {
    const st = fs.statfsSync(p); const used = st.blocks - st.bfree; const seen = used + st.bavail;
    if (!(st.blocks > 0) || !(seen > 0)) return { totalBytes: null, freeBytes: null, usedPct: null };
    return { totalBytes: st.blocks * st.bsize, freeBytes: st.bavail * st.bsize, usedPct: (100 * used) / seen };
  } catch { return { totalBytes: null, freeBytes: null, usedPct: null }; }
}

// Defaults when config/team.json budgets lack the keys; config/team.json carries the same values (drift test:
// disk-defaults.test.mjs).
export const DISK_DEFAULTS = Object.freeze({ diskWarnPct: 80, diskStopPct: 90, targetMaxGB: 40 });
export const DU_TIMEOUT_MS = 60_000;
/** Bytes on disk of <copy>/target (du -s --block-size=1, 60 s limit). No target/ = 0; du failing = null. */
export function targetSize(copy) {
  const t = path.join(copy, 'target');
  try { if (!fs.lstatSync(t).isDirectory()) return 0; } catch (e) { return e.code === 'ENOENT' ? 0 : null; }
  try {
    const out = execFileSync('du', ['-s', '--block-size=1', t], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: DU_TIMEOUT_MS });
    const n = Number(out.trim().split(/\s/)[0]); return Number.isFinite(n) ? n : null;
  } catch { return null; }
}

export const fmtBytes = (n) => {
  if (!Number.isFinite(n)) return 'unknown';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${i ? v.toFixed(1) : v} ${u[i]}`;
};
export const fmtPct = (p) => (Number.isFinite(p) ? `${Math.round(p * 10) / 10}%` : 'unknown');

// ---------------------------------------------------------------- target/ removal (D-098 item 2)
export const REMOVING = 'target.removing-';
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const within = (p, dir) => p.startsWith(dir + path.sep);

/** Step 1 of removing <copy>/target whole: rename it to <copy>/target.removing-<pid> (same file system), so an
 *  interrupted removal never leaves a target/ without its CACHEDIR.TAG (lesson T-390). Only when the copy's real
 *  path lies inside the real pool folder and target/ is a real folder (no link followed out of the pool).
 *  -> { moved: path } | { skip: reason } | { error: message } */
export function moveTargetAside(poolDir, copy, pid = process.pid) {
  const pool = realOr(poolDir); const real = realOr(copy);
  if (!pool || !real) return { skip: 'copy or pool folder not found' };
  if (!within(real, pool) || path.dirname(real) !== pool) return { skip: `${copy} lies outside the pool folder ${pool} (link): not touched` };
  const t = path.join(real, 'target');
  let st; try { st = fs.lstatSync(t); } catch (e) { return e.code === 'ENOENT' ? { skip: 'no target/' } : { error: e.message }; }
  if (!st.isDirectory()) return { skip: 'target is not a folder: not touched' };
  const aside = path.join(real, `${REMOVING}${pid}`);
  try { fs.renameSync(t, aside); } catch (e) { return { error: e.message }; }
  return { moved: aside };
}
/** Step 2: remove the renamed folder (links unlinked, never followed). -> null | error message */
export function removeAside(aside) {
  try { removeTree(aside); return null; } catch (e) { return e.message; }
}
/** Leftovers of an interrupted removal in the copies whose real folder lies in the pool: [{ copy, name, path, pid }]. */
export function removalLeftovers(poolDir, copies) {
  const out = []; const pool = realOr(poolDir); if (!pool) return out;
  for (const c of copies) {
    const d = realOr(path.join(poolDir, c)); if (!d || path.dirname(d) !== pool) continue; let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names.filter((x) => x.startsWith(REMOVING))) out.push({ copy: c, name: n, path: path.join(d, n), pid: Number(n.slice(REMOVING.length)) });
  }
  return out;
}

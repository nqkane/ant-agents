// Cargo settings for every run the tool starts (team slot, hand-off, landing, nightly, install), from
// config/team.json "cargo". The cap used to live in untracked .cargo/config.toml files, one of them in /tmp, which a
// reboot loses (decisions 2026-12-05). Environment variables win over every config.toml, so the tool's values hold.
//   jobs         CARGO_BUILD_JOBS: the compile-job cap per run (peak memory)
//   configRoots  folders whose .cargo/config.toml doctor inspects (cargo runs outside the tool still read them)
// Build output is never shared between clones or agents (owner, decisions 2026-12-05): every run builds in its own
// clone's target/, which goes away with the clone. So the tool sets no target or build dir and no compiler wrapper,
// and strips any it inherits: a shared folder mixed cxx-generated output between clones (T-040), and cargo names a
// workspace crate's output alike in every clone and judges freshness by file times, so one clone ran another's code
// (T-038 evidence). sccache is excluded by the same rule.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const KEYS = ['_doc', 'jobs', 'configRoots'];
// Variables that would move build output out of the clone or reuse another run's compiled output
export const STRIP = ['CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET_DIR', 'CARGO_BUILD_BUILD_DIR', 'RUSTC_WRAPPER',
  'CARGO_BUILD_RUSTC_WRAPPER', 'RUSTC_WORKSPACE_WRAPPER', 'CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER'];
export const expandHome = (p) => String(p).replace(/^~(?=\/|$)/, os.homedir());
const jobsOk = (j) => Number.isInteger(j) && j > 0;

// The variables to add to a run's environment. A value doctor rejects is left out (cargo's own default applies).
export function env(c) {
  return c && jobsOk(c.jobs) ? { CARGO_BUILD_JOBS: String(c.jobs) } : {};
}

// The caller's environment minus every shared-output variable, plus the cap.
export function runEnv(base, c) {
  const e = { ...base };
  for (const k of STRIP) delete e[k];
  return { ...e, ...env(c) };
}

// doctor lines. root = planning folder (configRoots may be relative to it).
export function problems(c, root) {
  const out = [];
  if (!c) return []; // optional: only Rust projects set "cargo" (init --stack rust)
  if (c.jobs === undefined) out.push('config/team.json has no cargo.jobs: compile jobs are not capped');
  else if (!jobsOk(c.jobs)) out.push(`cargo.jobs must be a whole number ≥ 1, is ${JSON.stringify(c.jobs)}: not applied`);
  for (const k of Object.keys(c)) if (!KEYS.includes(k)) out.push(`cargo.${k} is not a setting (allowed: jobs, configRoots; build output is never shared between clones): remove it`);
  for (const r of c.configRoots || []) {
    const f = path.join(path.resolve(root, expandHome(r)), '.cargo', 'config.toml');
    let text = ''; try { text = fs.readFileSync(f, 'utf8'); } catch {}
    if (!/^\s*jobs\s*=\s*[1-9]/m.test(text)) out.push(`${f}: no jobs cap, so cargo runs outside the tool are uncapped there (a reboot empties /tmp): add [build] jobs = ${jobsOk(c.jobs) ? c.jobs : 3}`);
    for (const key of ['target-dir', 'build-dir', 'rustc-wrapper', 'rustc-workspace-wrapper']) {
      if (new RegExp(`^\\s*${key}\\s*=`, 'm').test(text)) out.push(`${f} sets ${key}: build output is never shared between clones (owner); remove the line`);
    }
  }
  return out;
}

// One command line from argv: a single argument is shell text as given (`-- "a && b"`); several are quoted where
// needed, so `-- bash -c "cd x && y"` reaches bash as three words (retro inbox: slot quoting).
export function shellJoin(args) {
  if (args.length === 1) return args[0];
  return args.map((a) => (/^[A-Za-z0-9_\/.,:@%+=-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ');
}

// ---------------------------------------------------------------- internal path dependencies (D-074 R3)
// A task may add or drop a dependency on another workspace member in its own crate's Cargo.toml (and the matching
// lines of the root Cargo.lock) without a deps task. Allow-list: the only changed lines are
//   name = { path = "<rel>" }   in [dependencies], [dev-dependencies] or [build-dependencies], where <rel> leads to a
//   workspace member whose package name is <name>;
// and in Cargo.lock only the dependency list of the task's own crate changes, by bare member names. Every package's
// name/version/source/checksum and every other line stay byte-equal. Anything else, or any parse doubt, is false
// (the file stays a `deps` change). The tier is not touched here (config/tiers.json keeps it at 2).
const PATH_DEP = /^\s*([A-Za-z0-9_-]+)\s*=\s*\{\s*path\s*=\s*"([^"\\]+)"\s*\}\s*$/;
const DEP_SECTIONS = ['dependencies', 'dev-dependencies', 'build-dependencies'];
const posix = path.posix;

/** Workspace member globs of a root Cargo.toml (`members = [...]` under [workspace]); null when not parseable. */
export function memberGlobs(rootToml) {
  let section = ''; let buf = null;
  for (const line of String(rootToml).split('\n')) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (buf === null && h) { section = h[1].trim(); continue; }
    if (buf !== null) { buf += ` ${line}`; if (line.includes(']')) break; continue; }
    if (section === 'workspace' && /^\s*members\s*=/.test(line)) { buf = line.slice(line.indexOf('=') + 1); if (buf.includes(']')) break; }
  }
  if (buf === null) return null;
  const m = /^\s*\[([^\]]*)\]\s*(#.*)?$/.exec(buf.trim().replace(/\s+/g, ' ')); if (!m) return null;
  const items = m[1].split(',').map((x) => x.trim()).filter(Boolean);
  if (!items.every((x) => /^"[A-Za-z0-9_./*-]+"$/.test(x))) return null; // a segment `*` = any one folder name
  return items.map((x) => x.slice(1, -1));
}
export const globMatch = (glob, dir) => {
  const g = glob.split('/'); const d = dir.split('/');
  return g.length === d.length && g.every((s, i) => (s === '*' ? d[i] !== '' && d[i] !== '.' && d[i] !== '..' : s === d[i]));
};
/** The [package] name of a crate's Cargo.toml text, or null. */
export function packageName(toml) {
  let section = '';
  for (const line of String(toml || '').split('\n')) {
    const h = /^\s*\[([^\]]+)\]\s*$/.exec(line); if (h) { section = h[1].trim(); continue; }
    const n = section === 'package' && /^\s*name\s*=\s*"([A-Za-z0-9_-]+)"\s*$/.exec(line); if (n) return n[1];
  }
  return null;
}

/**
 * Is the change of crateDir/Cargo.toml only internal path dependencies?
 * read(file) → the file's text at the new commit, or null when absent (used for the root Cargo.toml and members).
 * Returns { ok, added: [names], reason }.
 */
export function pathDepOnly(crateDir, before, after, read) {
  const no = (reason) => ({ ok: false, reason, added: [] });
  if (before == null || after == null) return no('Cargo.toml added or removed');
  const globs = memberGlobs(read('Cargo.toml')); if (!globs) return no('workspace members not readable');
  const isMemberDep = (name, rel) => {
    if (rel.startsWith('/') || /^[a-z]:/i.test(rel)) return false;
    const dir = posix.normalize(posix.join(crateDir, rel)).replace(/\/$/, '');
    if (dir === '.' || dir.startsWith('../') || dir === '..' || dir === crateDir) return false;
    if (!globs.some((g) => globMatch(g, dir))) return false;
    return packageName(read(`${dir}/Cargo.toml`)) === name;
  };
  // every other line, in order, tagged with the section it sits in (a line moved to another table is a change); member
  // path deps aside. Blank lines and the header of a dependency table do not count, so a new [dev-dependencies] table
  // holding only a member path dep passes.
  const split = (text) => {
    let section = ''; const rest = []; const deps = [];
    for (const line of String(text).split('\n')) {
      const h = /^\s*\[([^\]]+)\]\s*$/.exec(line); if (h) section = h[1].trim();
      if (!line.trim() || (h && DEP_SECTIONS.includes(section))) continue;
      const d = !h && DEP_SECTIONS.includes(section) && PATH_DEP.exec(line);
      if (d && isMemberDep(d[1], d[2])) deps.push(`${section}\0${d[1]}`); else rest.push(`${section}\0${line}`);
    }
    return { rest: rest.join('\n'), deps };
  };
  const a = split(before); const b = split(after);
  if (a.rest !== b.rest) return no('lines other than workspace-member path dependencies changed');
  if (new Set(b.deps).size !== b.deps.length) return no('a path dependency is listed twice');
  return { ok: true, added: [...new Set(b.deps.map((x) => x.split('\0')[1]))], reason: '' };
}

/** Cargo.lock → { head, packages: [{ name, text, deps }] }; null on anything unexpected. */
export function parseLock(text) {
  const parts = String(text).split(/\n(?=\[\[package\]\]\n)/);
  const head = parts[0].startsWith('[[package]]\n') ? '' : parts.shift();
  const packages = [];
  for (const p of parts) {
    const m = /^\[\[package\]\]\nname = "([^"]+)"\n/.exec(p); if (!m) return null;
    const dm = /\ndependencies = \[\n((?: "[^"\n]+",\n)*)\]\n/.exec(p);
    const deps = dm ? dm[1].split('\n').filter(Boolean).map((l) => l.trim().slice(1, -2)) : [];
    const textNoDeps = dm ? p.replace(dm[0], '\n') : p;
    if (/\ndependencies\s*=/.test(textNoDeps)) return null; // a dependency list in a form not read above
    packages.push({ name: m[1], text: textNoDeps, deps });
  }
  return { head, packages };
}

/**
 * Is the Cargo.lock change only the own crate's dependency list gaining or losing bare names of workspace members?
 * members: package names of the workspace members (their lock entries carry no source).
 */
export function lockDepOnly(before, after, ownCrate, members) {
  const a = parseLock(before); const b = parseLock(after);
  if (!a || !b) return { ok: false, reason: 'Cargo.lock not readable' };
  if (a.head !== b.head || a.packages.length !== b.packages.length) return { ok: false, reason: 'packages added, removed or the header changed' };
  for (let i = 0; i < a.packages.length; i++) {
    const x = a.packages[i]; const y = b.packages[i];
    if (x.name !== y.name || x.text !== y.text) return { ok: false, reason: `package ${y.name}: version, source, checksum or another line changed` };
    if (x.deps.join('\n') === y.deps.join('\n')) continue;
    if (x.name !== ownCrate) return { ok: false, reason: `the dependencies of ${x.name} changed` };
    const gone = x.deps.filter((d) => !y.deps.includes(d)); const added = y.deps.filter((d) => !x.deps.includes(d));
    const memberLike = (d) => members.includes(d) && !/\s/.test(d);
    if (![...gone, ...added].every(memberLike)) return { ok: false, reason: `${ownCrate} gained or lost a dependency that is not a workspace member` };
    const entry = (n) => b.packages.find((p) => p.name === n);
    if (!added.every((d) => entry(d) && !/\nsource = /.test(entry(d).text))) return { ok: false, reason: 'a member lock entry has a source' };
  }
  return { ok: true, reason: '' };
}

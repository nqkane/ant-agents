// Hermetic planning copies for the tool tests (D-089): the code and rules under test come from this repo, everything
// the team writes (tracking, state, research) comes from tools/test/fixtures/planning, never from the live files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const FIXTURE = path.join(SRC, 'tools', 'test', 'fixtures', 'planning');
/** What a test may copy from the live repo: code, rules, templates and the top-level docs. One list (the guard reads it). */
export const CODE_DIRS = ['tools', 'config', 'rules', '.claude', 'templates'];
export const ROOT_FILES = ['CLAUDE.md', 'README.md', '.gitignore', '.gitattributes'];
const SKIP = new Set(['.git', 'node_modules', 'store', 'logs', 'settings.local.json', 'dashboard.html']);

function copy(from, to, fill = (b) => b) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const a = path.join(from, e.name); const b = path.join(to, e.name);
    if (e.isDirectory()) copy(a, b, fill); else fs.writeFileSync(b, fill(fs.readFileSync(a)));
  }
}

/** Lay a planning folder at `dir`: `dirs` (default all CODE_DIRS) and ROOT_FILES copied from this repo, then the fixture
 *  tracking/state/research on top, with {{DATE}} and {{NOW}} set to today (a roll-up clock that does not rot). */
export function fixturePlan(dir, { dirs = CODE_DIRS } = {}) {
  for (const d of dirs) {
    if (!CODE_DIRS.includes(d)) throw new Error(`fixturePlan: ${d} is not code (allowed: ${CODE_DIRS.join(', ')})`);
    copy(path.join(SRC, d), path.join(dir, d));
  }
  for (const f of ROOT_FILES) if (fs.existsSync(path.join(SRC, f))) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
  const now = new Date(); const date = now.toISOString().slice(0, 10); const stamp = `${date} ${now.toISOString().slice(11, 16)}`;
  const fill = (buf) => Buffer.from(buf.toString('utf8').replaceAll('{{DATE}}', date).replaceAll('{{NOW}}', stamp));
  copy(FIXTURE, dir, fill);
  return hermeticConfig(dir);
}

/** The copy's config/team.json points scratchRoot at a root inside the copy that does not exist (T-479): a stray file
 *  in the live scratch root never reaches a test (doctor, scratch hooks). Call it on every copy of `config`; the guard
 *  in tools.test.mjs refuses a test file that copies config without it. A test that sets its own root does so after. */
export function scratchRootOf(dir) { return `${dir}/.scratch-root/s/*/scratchpad`; }
export function hermeticConfig(dir) {
  const f = path.join(dir, 'config', 'team.json');
  if (!fs.existsSync(f)) return dir;
  const cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
  cfg.scratchRoot = scratchRootOf(dir);
  // Hermetic tests: areas and tier rules come from fixtures/config (a Rust workspace with kernel/doc/commands areas), never
  // from the project's live config, so a project may change both freely. Tests of the optional Rust stack need "cargo".
  for (const n of ['areas.json', 'tiers.json']) {
    const fx = path.join(FIXTURE, '..', 'config', n);
    if (fs.existsSync(fx)) fs.copyFileSync(fx, path.join(dir, 'config', n));
  }
  if (!cfg.project) cfg.project = 'fixture';
  if (!cfg.cargo) cfg.cargo = { jobs: 3, configRoots: [] };
  fs.writeFileSync(f, JSON.stringify(cfg, null, 2) + '\n');
  return dir;
}

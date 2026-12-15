// Planning-repo commit check (ported from a previous project, with its tests):
// a staged tracking/notes/T-NNN.md must be named in the commit title, so one agent's commit cannot carry another's
// note (the `git add tracking` slips). Archive commits (title contains "archive") move many notes and are exempt.
// Hook: .git/hooks/commit-msg → node tools/check-commit.mjs "$1".  Install: node tools/check-commit.mjs --install
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const namesId = (title, id) => new RegExp(`(^|[^A-Za-z0-9-])${id}(?![A-Za-z0-9])`).test(title);
export function check(title, files) {
  if (/archive/i.test(title)) return [];
  return files.map((f) => [f, /^tracking\/notes\/(T-\d+)\.md$/.exec(f)]).filter(([, m]) => m && !namesId(title, m[1]))
    .map(([file, m]) => ({ file, id: m[1] }));
}
export const titleOk = (t) => /^\[(dev\d+|qa|ux|tech-lead|security|po|coordinator)\] \S.+/.test(t);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv[2];
  if (a === '--install') {
    fs.writeFileSync(path.join(ROOT, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\nexec node "$(git rev-parse --show-toplevel)/tools/check-commit.mjs" "$1"\n', { mode: 0o755 });
    console.log('installed .git/hooks/commit-msg'); process.exit(0);
  }
  const title = (fs.readFileSync(a, 'utf8').split(/\r?\n/).find((l) => !l.startsWith('#')) || '').trim();
  if (!titleOk(title)) { console.error('commit refused: title must be "[<role>] <what>"'); process.exit(1); }
  const staged = execFileSync('git', ['-C', ROOT, 'diff', '--cached', '--name-only', '--diff-filter=AM'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
  const bad = check(title, staged);
  if (bad.length) { console.error('commit refused: a task note in this commit is not named in the title.'); bad.forEach((b) => console.error(`  ${b.file} needs "${b.id}"`)); process.exit(1); }
}

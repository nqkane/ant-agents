// T-393 (D-098 item 1): the disk levels have one source in code (lib/disk.mjs DISK_DEFAULTS, used when budgets lack
// a key) and a copy in config/team.json budgets; this drift test keeps the two equal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DISK_DEFAULTS } from '../lib/disk.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('config/team.json budgets carry the disk levels of lib/disk.mjs DISK_DEFAULTS', () => {
  const b = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'team.json'), 'utf8')).budgets;
  for (const [k, v] of Object.entries(DISK_DEFAULTS)) assert.equal(b[k], v, `budgets.${k}`);
  assert.ok(DISK_DEFAULTS.diskWarnPct < DISK_DEFAULTS.diskStopPct, 'warn below stop');
});

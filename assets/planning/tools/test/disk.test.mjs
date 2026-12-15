// Run: node --test tools/test/   (no packages, no network)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { poolOrphans, bigFiles, removeTree } from '../lib/disk.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'disk-'));
const put = (p, bytes = 1) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(bytes)); };

test('pool orphans: leftover folders and loose files, never the configured copies', () => {
  const d = tmp(); ['wc-1', 'wc-2', 'review-T-076'].forEach((n) => fs.mkdirSync(path.join(d, n))); put(path.join(d, 'B-10-check.log'));
  assert.deepEqual(poolOrphans(d, ['wc-1', 'wc-2']).map((p) => path.basename(p)).sort(), ['B-10-check.log', 'review-T-076']);
  assert.deepEqual(poolOrphans(path.join(d, 'missing'), []), []);
});

test('big files: threshold, skips node_modules and .git', () => {
  const d = tmp();
  put(path.join(d, 'qa', 'b18', 'big.mp4'), 2048); put(path.join(d, 'qa', 'b19', 'big.mp4'), 2048);
  put(path.join(d, 'node_modules', 'x', 'huge.bin'), 4096); put(path.join(d, '.git', 'pack.bin'), 4096); put(path.join(d, 'small.txt'), 10);
  const big = bigFiles(d, 1024);
  assert.deepEqual(big.map((f) => path.relative(d, f.file)).sort(), [path.join('qa', 'b18', 'big.mp4'), path.join('qa', 'b19', 'big.mp4')]);
  assert.equal(bigFiles(d, 1024, [path.join(d, 'qa')]).length, 0, 'skip list honoured');
});

test('removeTree unlinks a junction/symlink and never deletes what it points to (node_modules lesson)', () => {
  const d = tmp(); const shared = path.join(d, 'shared-node_modules'); put(path.join(shared, 'pkg', 'index.js'));
  const orphan = path.join(d, 'pool', 'old-task'); put(path.join(orphan, 'notes.txt'));
  fs.symlinkSync(shared, path.join(orphan, 'node_modules'), 'junction');
  removeTree(orphan);
  assert.ok(!fs.existsSync(orphan), 'orphan removed');
  assert.ok(fs.existsSync(path.join(shared, 'pkg', 'index.js')), 'link target untouched');
  // a link passed directly is unlinked, target kept
  const link = path.join(d, 'direct-link'); fs.symlinkSync(shared, link, 'junction'); removeTree(link);
  assert.ok(!fs.existsSync(link) && fs.existsSync(path.join(shared, 'pkg', 'index.js')));
});

// Contract suite for the shared-state store (rules/shared.md §9). Any future backend (service) must pass this
// same file unchanged before the switch. Run: node --test tools/test/
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

process.env.TEAM_STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
const store = await import('../lib/store.mjs');

test('lease: exclusive, fencing tokens strictly increase', () => {
  const a = store.acquireLock('landing', 'dev1', 60_000);
  assert.ok(a);
  assert.equal(store.acquireLock('landing', 'dev2', 60_000), null);
  assert.ok(store.verifyLock('landing', a));
  assert.ok(store.releaseLock('landing', a));
  const b = store.acquireLock('landing', 'dev2', 60_000);
  assert.ok(b > a, 'new holder gets a larger token');
  assert.equal(store.verifyLock('landing', a), false, 'old token is fenced out');
  store.releaseLock('landing', b);
});

test('lease: expiry by the store clock frees the lock; the stale holder cannot renew', () => {
  const a = store.acquireLock('area:migrations', 'dev1', 1);
  store.sleep(5);
  const b = store.acquireLock('area:migrations', 'dev2', 60_000);
  assert.ok(b > a);
  assert.equal(store.renewLock('area:migrations', a, 60_000), false);
  store.releaseLock('area:migrations', b);
});

test('release with a wrong token does nothing', () => {
  const a = store.acquireLock('x', 'dev1', 60_000);
  assert.equal(store.releaseLock('x', a + 1000), false);
  assert.ok(store.verifyLock('x', a));
  store.releaseLock('x', a);
});

test('slots: capacity respected, higher priority first', () => {
  const s1 = store.trySlot('a', 'dev1', 0, 60_000, 1); assert.ok(s1);
  assert.equal(store.trySlot('b', 'dev2', 0, 60_000, 1), null);   // queued
  assert.equal(store.trySlot('land', 'dev3', 10, 60_000, 1), null); // queued, higher prio
  store.releaseSlot(s1.token);
  assert.equal(store.trySlot('b', 'dev2', 0, 60_000, 1), null, 'landing waiter goes first');
  const l = store.trySlot('land', 'dev3', 10, 60_000, 1); assert.ok(l);
  store.releaseSlot(l.token);
  const b = store.trySlot('b', 'dev2', 0, 60_000, 1); assert.ok(b); store.releaseSlot(b.token);
});

test('slots: a holder or waiter the caller reports gone is dropped at the next poll and by a sweep', () => {
  const dead = new Set(); const gone = (x) => dead.has(x.pid);
  const a = store.trySlot('a', 'dev1', 0, 60_000, 1, { pid: 101, gone }); assert.ok(a);
  assert.equal(store.trySlot('w', 'dev2', 5, 60_000, 1, { pid: 102, gone }), null);
  assert.equal(store.trySlot('b', 'dev3', 0, 60_000, 1, { pid: 103, gone }), null, 'slot full, w first');
  dead.add(101); dead.add(102);
  const b = store.trySlot('b', 'dev3', 0, 60_000, 1, { pid: 103, gone }); assert.ok(b, 'dead holder and dead waiter skipped in one poll');
  assert.deepEqual(store.sweepSlots(gone), [], 'nothing left to sweep');
  dead.add(103); assert.deepEqual(store.sweepSlots(gone).map((x) => [x.kind, x.id]), [['slot', 'b']]);
  assert.equal(store.read().slots.length, 0);
  const c = store.trySlot('c', 'dev1', 0, 60_000, 1); assert.ok(c, 'no check given: lease rules only'); store.releaseSlot(c.token);
});

test('transactions are atomic across concurrent processes (no lost updates)', async () => {
  const url = new URL('../lib/store.mjs', import.meta.url).href;
  const code = `const s=await import(${JSON.stringify(url)});for(let i=0;i<25;i++)s.transact(x=>{x.counter=(x.counter||0)+1});`;
  const before = store.read().counter || 0;
  const codes = await Promise.all([1, 2, 3, 4].map(() => new Promise((res) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', code], { env: process.env, stdio: 'inherit' });
    p.on('exit', res);
  })));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal(store.read().counter, before + 100);
});

test('claim fields are additive (D-041): an old store without them reads; new fields survive a transaction', () => {
  store.transact((s) => { s.claims.old = { holder: 'dev1', task: 'T-001', since: 1, expiresAt: 2 }; });
  assert.deepEqual(store.read().claims.old, { holder: 'dev1', task: 'T-001', since: 1, expiresAt: 2 }, 'a claim without head reads as written');
  store.transact((s) => { s.claims.old.head = 'abc1234'; s.copies = { ...(s.copies || {}), old: { head: 'abc1234', at: 3 } }; s.agents.dev1 = { role: 'developer', wc: 'old' }; });
  const s = store.read();
  assert.equal(s.claims.old.head, 'abc1234'); assert.deepEqual(s.copies.old, { head: 'abc1234', at: 3 }); assert.equal(s.agents.dev1.wc, 'old');
  store.transact((x) => { delete x.claims.old; delete x.copies.old; delete x.agents.dev1; });
});

test('area-handoff mark (D-060 B): a lease with task, pid and host survives a transaction, blocks others, frees by token', () => {
  const tok = store.transact((s) => { const token = ++s.fence; s.locks['area-handoff:kernel'] = { holder: 'dev1', token, since: 1, expiresAt: Date.now() + 60_000, task: 'T-001', pid: 42, host: 'h' }; return token; });
  store.transact(() => {});
  const l = store.read().locks['area-handoff:kernel'];
  assert.deepEqual([l.task, l.pid, l.host, l.token], ['T-001', 42, 'h', tok]);
  assert.equal(store.acquireLock('area-handoff:kernel', 'dev3', 60_000), null, 'another holder is refused while it lives');
  assert.equal(store.releaseLock('area-handoff:kernel', tok + 1), false); assert.ok(store.releaseLock('area-handoff:kernel', tok));
});

test('a transaction whose function throws writes nothing (refusals inside a transaction leave the store as it was; D-085)', () => {
  store.transact((s) => { s.agents.dev9 = { role: 'developer', since: 1 }; });
  const file = path.join(process.env.TEAM_STATE_DIR, 'state.json'); const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => store.transact((s) => { s.agents.dev9.since = 2; s.rev += 5; throw new Error('refused'); }), /refused/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'state file byte-identical');
  assert.equal(store.read().agents.dev9.since, 1);
  store.transact((s) => { delete s.agents.dev9; });
});

test('area-handoff mark per task (D-086): `area-handoff:<area>:<task>` marks of one area coexist, survive, free by their own token', () => {
  const [a, b] = store.transact((s) => ['T-001', 'T-002'].map((task) => {
    const token = ++s.fence; s.locks[`area-handoff:kernel:${task}`] = { holder: 'dev1', token, since: 1, expiresAt: Date.now() + 60_000, task, pid: 42, host: 'h' }; return token;
  }));
  store.transact(() => {});
  const locks = store.read().locks;
  assert.deepEqual(Object.keys(locks).filter((k) => k.startsWith('area-handoff:kernel:')).sort(), ['area-handoff:kernel:T-001', 'area-handoff:kernel:T-002']);
  assert.equal(locks['area-handoff:kernel:T-002'].task, 'T-002');
  assert.equal(store.releaseLock('area-handoff:kernel:T-001', b), false, 'a token frees only its own mark');
  assert.ok(store.releaseLock('area-handoff:kernel:T-001', a));
  assert.ok(store.read().locks['area-handoff:kernel:T-002'], 'the other task keeps its mark');
  assert.ok(store.releaseLock('area-handoff:kernel:T-002', b));
});

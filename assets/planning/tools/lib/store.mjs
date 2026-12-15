// Shared-state interface (claims, locks, slots, agents, main/nightly state).
// File backend today. The semantics are those a future service must keep:
//   - every change is one atomic transaction (read-modify-write under a mutex)
//   - liveness by lease (expiresAt from the STORE's clock); the caller may add a check that a holder is gone
//     (opts.gone, e.g. its process ended on this machine), which frees its slot or queue place at once (T-028)
//   - every grant returns a strictly increasing fencing token (s.fence)
// To move to a service: re-implement read/transact/now behind the same exports,
// run tools/test-store.mjs against both, switch once. Never run two authoritative stores.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = process.env.TEAM_STATE_DIR || path.join(ROOT, 'state', 'store'); // override = tests only
const FILE = path.join(DIR, 'state.json');
const MUTEX = path.join(DIR, '.mutex');
export const STALE_MS = 30_000; // a mutex older than this is taken over
export const MUTEX_WAIT_MS = 15_000; // a writer waits this long, then fails 'state store busy'

const EMPTY = () => ({
  rev: 0, fence: 0, status: 'paused', limits: {}, copies: {}, // copies[wc] = { head, at } at release (D-041)
  locks: {}, slots: [], waiters: [], claims: {}, agents: {},
  main: {}, nightly: { state: 'unknown' }, usage: null,
});

export const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const now = () => Date.now(); // the store's clock; a service supplies its own

function withMutex(fn) {
  fs.mkdirSync(DIR, { recursive: true });
  const deadline = Date.now() + MUTEX_WAIT_MS;
  for (;;) {
    try { fs.mkdirSync(MUTEX); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(MUTEX).mtimeMs > STALE_MS) { fs.rmdirSync(MUTEX); continue; } } catch {}
      if (Date.now() > deadline) throw new Error(`state store busy (mutex held > ${MUTEX_WAIT_MS / 1000}s)`);
      sleep(40 + Math.random() * 80);
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(MUTEX); } catch {} }
}

export function read() {
  try { return { ...EMPTY(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; }
  catch (e) { if (e.code === 'ENOENT') return EMPTY(); throw e; }
}

function write(s) {
  const tmp = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 1));
  fs.renameSync(tmp, FILE);
}

/** Atomic read-modify-write. fn may mutate s and return a value. */
export function transact(fn) {
  return withMutex(() => { const s = read(); const out = fn(s); s.rev += 1; write(s); return out; });
}

/** Serialise writes to other tracking files (task list) under the same mutex. */
export const exclusive = withMutex;

// ---- leases (named locks) -------------------------------------------------
export function acquireLock(name, holder, ttlMs, meta = {}) {
  return transact((s) => {
    const l = s.locks[name];
    if (l && l.expiresAt > now() && l.holder !== holder) return null;
    const token = ++s.fence;
    s.locks[name] = { holder, token, since: now(), expiresAt: now() + ttlMs, ...meta };
    return token;
  });
}
export function renewLock(name, token, ttlMs) {
  return transact((s) => {
    const l = s.locks[name];
    if (!l || l.token !== token || l.expiresAt <= now()) return false;
    l.expiresAt = now() + ttlMs; return true;
  });
}
export function releaseLock(name, token) {
  return transact((s) => {
    const l = s.locks[name];
    if (l && (token === undefined || l.token === token)) { delete s.locks[name]; return true; }
    return false;
  });
}
export function verifyLock(name, token) {
  const l = read().locks[name];
  return !!l && l.token === token && l.expiresAt > now();
}

// ---- bounded heavy-run slots, priority queue ------------------------------
export function trySlot(id, holder, prio, ttlMs, capacity, opts = {}) {
  const gone = opts.gone || (() => false); const me = opts.pid ? { pid: opts.pid, host: opts.host } : {};
  return transact((s) => {
    s.slots = s.slots.filter((x) => x.expiresAt > now() && !gone(x));
    s.waiters = s.waiters.filter((w) => w.seen > now() - 120_000 && !gone(w)); // waiters must keep polling
    let w = s.waiters.find((x) => x.id === id);
    if (!w) { w = { id, holder, prio, since: now(), ...me }; s.waiters.push(w); }
    w.seen = now();
    const first = [...s.waiters].sort((a, b) => b.prio - a.prio || a.since - b.since)[0];
    if (s.slots.length < capacity && first.id === id) {
      s.waiters = s.waiters.filter((x) => x.id !== id);
      const token = ++s.fence;
      s.slots.push({ id, holder, token, since: now(), expiresAt: now() + ttlMs, ...me });
      return { token, waitedMs: now() - w.since };
    }
    return null;
  });
}
/** Remove slots and waiters whose holder is gone; returns what was removed (no write when nothing is). */
export function sweepSlots(gone) {
  const s0 = read(); if (!s0.slots.some(gone) && !s0.waiters.some(gone)) return [];
  return transact((s) => {
    const out = [...s.slots.filter(gone).map((x) => ({ ...x, kind: 'slot' })), ...s.waiters.filter(gone).map((x) => ({ ...x, kind: 'waiter' }))];
    s.slots = s.slots.filter((x) => !gone(x)); s.waiters = s.waiters.filter((x) => !gone(x)); return out;
  });
}
export function leaveQueue(id) { return transact((s) => { s.waiters = s.waiters.filter((x) => x.id !== id); }); }
export function releaseSlot(token) {
  return transact((s) => { s.slots = s.slots.filter((x) => x.token !== token); });
}

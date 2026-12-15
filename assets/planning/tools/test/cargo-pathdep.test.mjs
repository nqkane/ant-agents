// The internal path dependency allow-list (D-074 R3, lib/cargo.mjs), unit level: the cases the end-to-end tests of
// gate-items.test.mjs leave out (builder's tests, T-272). Real Cargo.toml shapes of the product: glob members,
// workspace-inherited deps, dev-dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memberGlobs, packageName, pathDepOnly, lockDepOnly, globMatch } from '../lib/cargo.mjs';

const ROOT = '[workspace]\nresolver = "3"\nmembers = ["crates/*", "apps/*", "tests/e2e"]\n\n[workspace.dependencies]\nserde = "1"\n';
const crate = (name, deps = '', dev = '') => `[package]\nname = "${name}"\nversion.workspace = true\n\n[dependencies]\n${deps}serde.workspace = true\n${dev ? `\n[dev-dependencies]\n${dev}` : ''}\n[lints]\nworkspace = true\n`;
const FILES = {
  'Cargo.toml': ROOT,
  'crates/acme-kernel/Cargo.toml': crate('acme-kernel'),
  'crates/acme-doc/Cargo.toml': crate('acme-doc'),
  'apps/cli/Cargo.toml': crate('acme-cli'),
  'tests/e2e/Cargo.toml': crate('acme-e2e'),
  'vendor/x/Cargo.toml': crate('x'),
};
const read = (f) => FILES[f] ?? null;
const DIR = 'crates/acme-doc';
const before = crate('acme-doc');
const ok = (after, b = before) => pathDepOnly(DIR, b, after, read).ok;

test('members: glob and exact members parsed; a bad list is null (= deps)', () => {
  assert.deepEqual(memberGlobs(ROOT), ['crates/*', 'apps/*', 'tests/e2e']);
  assert.equal(memberGlobs('[package]\nname = "a"\n'), null);
  assert.equal(memberGlobs('[workspace]\nmembers = [some.thing]\n'), null);
  assert.equal(globMatch('crates/*', 'crates/a'), true);
  assert.equal(globMatch('crates/*', 'crates/a/b'), false);
  assert.equal(globMatch('crates/*', 'crates/..'), false);
  assert.equal(packageName(crate('q')), 'q');
});

test('path dep: allowed shapes (dependencies, dev-dependencies, an app member, removal)', () => {
  assert.ok(ok(crate('acme-doc', 'acme-kernel = { path = "../acme-kernel" }\n')));
  assert.ok(ok(crate('acme-doc', '', 'acme-kernel = { path = "../acme-kernel" }\n')));
  assert.ok(ok(crate('acme-doc', 'acme-cli = { path = "../../apps/cli" }\n')));
  assert.ok(ok(before, crate('acme-doc', 'acme-kernel = { path = "../acme-kernel" }\n')), 'dropping one');
});

test('path dep: everything else stays deps', () => {
  const bad = {
    'a version key': 'acme-kernel = { path = "../acme-kernel", version = "0.1" }\n',
    'a package rename key': 'k = { path = "../acme-kernel", package = "acme-kernel" }\n',
    'the key is not the member\'s package name': 'serde2 = { path = "../acme-kernel" }\n',
    'a non-member folder': 'x = { path = "../../vendor/x" }\n',
    'a member path with ..': 'acme-kernel = { path = "../acme-kernel/../acme-kernel/.." }\n',
    'an absolute path': 'acme-kernel = { path = "/crates/acme-kernel" }\n',
    'itself': 'acme-doc = { path = "." }\n',
    'a trailing comment': 'acme-kernel = { path = "../acme-kernel" } # x\n',
    'a registry dep': 'anyhow = "1"\n',
    'a workspace dep': 'serde_json.workspace = true\n',
    'twice': 'acme-kernel = { path = "../acme-kernel" }\nacme-kernel = { path = "../acme-kernel" }\n',
  };
  for (const [why, dep] of Object.entries(bad)) assert.equal(ok(crate('acme-doc', dep)), false, why);
  const inFeatures = before.replace('[lints]', '[target.\'cfg(unix)\'.dependencies]\nacme-kernel = { path = "../acme-kernel" }\n\n[lints]');
  assert.equal(ok(inFeatures), false, 'a target-specific section');
  assert.equal(ok(before.replace('serde.workspace = true', '[dev-dependencies]\nserde.workspace = true')), false, 'a line moved to another table by a new header');
  assert.equal(pathDepOnly(DIR, null, before, read).ok, false, 'a new Cargo.toml');
  assert.equal(pathDepOnly(DIR, before, crate('acme-doc', 'acme-kernel = { path = "../acme-kernel" }\n'), (f) => (f === 'Cargo.toml' ? '' : read(f))).ok, false, 'members unreadable');
});

const pkg = (name, deps = [], extra = '') => `[[package]]\nname = "${name}"\nversion = "0.0.0"\n${extra}${deps.length ? `dependencies = [\n${deps.map((d) => ` "${d}",\n`).join('')}]\n` : ''}`;
const LOCK = (docDeps, more = '') => `version = 4\n\n${pkg('acme-doc', docDeps)}\n${pkg('acme-kernel', ['serde'])}\n${more}${pkg('serde', [], 'source = "registry+x"\nchecksum = "aa"\n').replace('0.0.0', '1.0.0')}`;
const MEMBERS = ['acme-doc', 'acme-kernel'];

test('lock: only the own crate gains or loses member names', () => {
  assert.ok(lockDepOnly(LOCK(['serde']), LOCK(['acme-kernel', 'serde']), 'acme-doc', MEMBERS).ok);
  assert.ok(lockDepOnly(LOCK(['acme-kernel', 'serde']), LOCK(['serde']), 'acme-doc', MEMBERS).ok, 'removal');
  assert.ok(lockDepOnly(LOCK([]), LOCK(['acme-kernel']), 'acme-doc', MEMBERS).ok, 'a first dependency list');
  const no = (a, b, why) => assert.equal(lockDepOnly(a, b, 'acme-doc', MEMBERS).ok, false, why);
  no(LOCK(['serde']), LOCK(['acme-kernel', 'serde'], pkg('acme-new')), 'a new [[package]]');
  no(LOCK(['serde']), LOCK(['anyhow', 'serde']), 'a non-member name');
  no(LOCK(['serde']), LOCK(['acme-kernel 0.0.0', 'serde']), 'a versioned entry');
  no(LOCK(['serde']), LOCK(['acme-kernel', 'serde']).replace('version = 4', 'version = 3'), 'the header');
  no(LOCK(['serde']), LOCK(['acme-kernel', 'serde']).replace('checksum = "aa"', 'checksum = "bb"'), 'a checksum');
  no(LOCK(['serde']), 'not a lock', 'unreadable');
  assert.equal(lockDepOnly(LOCK(['serde']), LOCK(['acme-kernel', 'serde']), 'acme-kernel', MEMBERS).ok, false, 'not the own crate');
});

// T-275 (T-272 review minor 1): the member check on names the own crate loses. A mutation that took every name as a
// member (memberLike always true) survived the tests above: a lock where the own crate drops a registry name must stay
// refused, alone or next to an allowed member name.
test('lock: the own crate losing a name that is not a member is refused (registry dep dropped)', () => {
  const no = (a, b, why) => assert.equal(lockDepOnly(a, b, 'acme-doc', MEMBERS).ok, false, why);
  no(LOCK(['serde']), LOCK([]), 'serde dropped');
  no(LOCK(['serde']), LOCK(['acme-kernel']), 'serde swapped for a member');
  no(LOCK(['anyhow', 'serde']), LOCK(['serde']), 'a name that is in no package dropped');
  assert.ok(lockDepOnly(LOCK(['acme-kernel', 'serde']), LOCK(['serde']), 'acme-doc', MEMBERS).ok, 'a member dropped stays allowed');
});

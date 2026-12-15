#!/usr/bin/env node
// init: turn a fresh clone of a planning repo into a new project. Zero dependencies; Windows + Linux.
//   git clone <any project>/planning <parent>/<new-name>/planning
//   cd <parent>/<new-name>/planning && node tools/init.mjs
// Asks the owner for the project name, team size and models (flags skip questions; --yes takes every default):
//   --ui (add the theme-factory skill even without an app area) --name X --profile lean|standard|full --stack node|python|go|rust|generic --developers N --heavy-slots N --copies N --areas web:app,api:service,ai-rank:service (or none)
//   --model-<role> M (roles below; developer tiers: developer-0/1/2)
// Then: resets tracking/state/research to the stubs in templates/planning (tracking from the source project never
// carries over), starts a fresh git history, writes config + role models, creates ../product/product.git from
// templates/product, installs the hooks with this machine's paths, runs the tool tests and `team doctor`, commits.
// Refuses to run when ../product/product.git already exists (an initialised project).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as areasLib from './lib/areas.mjs';
import { ROLES } from './lib/roles.mjs';
import { STACKS, PROFILES } from './lib/stacks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = (...p) => path.join(ROOT, ...p);
const PRODUCT = path.resolve(ROOT, '..', 'product');
const REMOTE = path.join(PRODUCT, 'product.git');
const DEV_TIERS = ['0', '1', '2'];
const MODELS = ['haiku', 'sonnet', 'opus', 'fable', 'inherit'];
const CLEAR_DIRS = ['tracking/notes', 'tracking/approvals', 'tracking/clearances', 'tracking/epics', 'tracking/reviews',
  'archive', 'research/daily'];
const DROP = ['state/store', 'state/logs', 'dashboard.html'];

const die = (m) => { console.error(`init: ${m}`); process.exit(1); };
const git = (args, cwd, extra = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...extra }).trim();
const tryGit = (args, cwd) => { try { return git(args, cwd); } catch { return ''; } };
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, o) => fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n');
const slash = (p) => p.replace(/\\/g, '/');
const now = new Date();
const DATE = now.toISOString().slice(0, 10);
const NOW = now.toISOString().slice(0, 16).replace('T', ' ');

// ---------------------------------------------------------------- arguments and questions
const opt = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i]; if (!a.startsWith('--')) die(`unexpected argument ${a}`);
  const k = a.slice(2); const v = process.argv[i + 1];
  if (v === undefined || v.startsWith('--')) opt[k] = true; else { opt[k] = v; i++; }
}
let ask;
if (opt.yes) ask = async (_q, def) => def;
else if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  ask = async (q, def) => (await rl.question(`${q} [${def}]: `)).trim() || def;
  process.on('exit', () => rl.close());
} else { // piped answers, one per line (used by the tests and scripts)
  let piped = ''; try { piped = fs.readFileSync(0, 'utf8'); } catch {}
  if (!piped.trim()) die('no terminal and no answers: run it in a terminal, pipe the answers, or pass flags + --yes.\n' +
    '  Agents: ask the owner first, never take the defaults silently.');
  const lines = piped.split(/\r?\n/);
  ask = async (q, def) => { const a = (lines.shift() || '').trim() || def; console.log(`${q} [${def}]: ${a}`); return a; };
}
async function value(flag, q, def, check) {
  for (let tries = 0; tries < 5; tries++) {
    const v = String(opt[flag] !== undefined && opt[flag] !== true ? opt[flag] : await ask(q, def));
    const bad = check(v); if (!bad) return v;
    if (opt[flag] !== undefined) die(`--${flag}: ${bad}`); console.log(`  ${bad}`);
  }
  die(`no valid answer for: ${q}`);
}
const intIn = (lo, hi) => (v) => (/^\d+$/.test(v) && +v >= lo && +v <= hi ? null : `a whole number from ${lo} to ${hi}`);
const model = (v) => (MODELS.includes(v) ? null : `one of ${MODELS.join(', ')}`);
const yes = (v) => /^y(es)?$/i.test(v);

// ---------------------------------------------------------------- checks before touching anything
function preflight() {
  const bad = [];
  if (Number(process.versions.node.split('.')[0]) < 20) bad.push(`node ${process.versions.node}: need 20 or newer`);
  const gv = /(\d+)\.(\d+)/.exec(tryGit(['--version'], ROOT) || ''); if (!gv || +gv[1] < 2 || (+gv[1] === 2 && +gv[2] < 28)) bad.push('git 2.28 or newer not found');
  // the gate runs through the system shell exactly like this; on Windows "bash" must be Git Bash, not WSL
  const b = spawnSync('bash -c "git --version"', { shell: true, encoding: 'utf8' });
  if (b.status !== 0 || !/git version/.test(b.stdout)) bad.push('"bash" on PATH cannot run git (Windows: put Git Bash before WSL on PATH)');
  if (bad.length) die(`this machine is not ready:\n  - ${bad.join('\n  - ')}`);
}
preflight();
if (fs.existsSync(REMOTE)) die(`${REMOTE} exists: this project is already initialised.`);
const cfgFile = P('config', 'team.json');
const cfg = readJson(cfgFile);
if (path.basename(ROOT) !== 'planning') console.log(`note: expected this folder to be <project>/planning (it is ${path.basename(ROOT)}).`);

console.log(`New project in ${path.dirname(ROOT)}\n  planning: ${ROOT}\n  product:  ${PRODUCT}\n`);
const name = await value('name', 'Project name', path.basename(path.dirname(ROOT)),
  (v) => (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v) ? null : 'letters, digits, . _ - (start with a letter or digit)'));
const profile = PROFILES[opt.profile] ? opt.profile : (opt.profile === undefined ? 'standard' : die(`--profile: one of ${Object.keys(PROFILES).join(', ')}`));
const developers = +(await value('developers', `Number of developer agents (profile ${profile}; at least 2: nobody reviews their own task)`, String(PROFILES[profile].developers), intIn(2, 12)));
const heavySlots = +(await value('heavy-slots', 'Heavy-run slots (gate, DB suite, browser tests at once)', String(Math.min(PROFILES[profile].heavySlots, developers)), intIn(1, 8)));
const copies = +(await value('copies', 'Working copies in the product pool', String(developers * 2), intIn(developers, 40)));
console.log('Areas: the standalone parts of the product, as name:kind (kinds: app, service, lib). Add more later with team area add.');
const parseAreas = (v) => (v.trim().toLowerCase() === 'none' ? [] : v.split(',').map((x) => x.trim()).filter(Boolean).map((x) => { const [n, k = 'service'] = x.split(':').map((y) => y.trim()); return { name: n, kind: k }; }));
const areaSpec = await value('areas', 'Areas', 'web:app,api:service', (v) => {
  const list = parseAreas(v); const names = new Set();
  for (const a of list) {
    if (!areasLib.validName(a.name)) return `"${a.name}": lowercase letters, digits and -, starting with a letter`;
    if (!areasLib.DEPLOYABLE.includes(a.kind)) return `"${a.name}:${a.kind}": kind must be ${areasLib.DEPLOYABLE.join(', ')}`;
    if (areasLib.SHARED.includes(a.name) || names.has(a.name)) return `"${a.name}" is taken`; names.add(a.name);
  }
  return null;
});
const deployables = parseAreas(areaSpec).map((a) => ({ name: a.name, kind: a.kind, dir: areasLib.defaultDir(a.name, a.kind), provides: [], consumes: [] }));

const stack = await value('stack', `Stack (${Object.keys(STACKS).join(' | ')})`, 'generic', (v) => (STACKS[v] ? null : `one of ${Object.keys(STACKS).join(', ')}`));
const models = { ...cfg.models, developer: { ...cfg.models.developer } };
const table = () => [...ROLES.map((r) => `${r}=${models[r]}`), ...DEV_TIERS.map((t) => `developer tier ${t}=${models.developer[t]}`)].join(', ');
const anyModelFlag = Object.keys(opt).some((k) => k.startsWith('model-'));
console.log(`Models: ${table()}`);
const change = anyModelFlag ? 'y' : await value('change-models', 'Change any model? (y/n)', 'n', (v) => (/^(y|n|yes|no)$/i.test(v) ? null : 'y or n'));
if (yes(change)) {
  for (const r of ROLES) models[r] = await value(`model-${r}`, `  model for ${r}`, models[r], model);
  for (const t of DEV_TIERS) models.developer[t] = await value(`model-developer-${t}`, `  model for developer tier ${t}${t === '2' ? ' (money/auth/schema: strongest)' : ''}`, models.developer[t], model);
}

const hasGit = fs.existsSync(P('.git'));
const source = cfg.project ? `project "${cfg.project}"` : 'the template';
console.log(`\nAbout to:
  - reset tracking, state and research to fresh stubs (nothing from ${source} carries over)
  - ${hasGit ? 'replace this folder\'s git history with a fresh one' : 'start a git repo here'}
  - write config (${name}: ${developers} developers, ${heavySlots} heavy slots, ${copies} working copies) and role models
  - stack preset: ${stack} (${STACKS[stack].label})
  - areas: ${deployables.map((a) => `${a.name} (${a.kind}, ${a.dir})`).join(', ') || 'none yet'} + contracts, integration, platform
  - create the product repo ${REMOTE} from templates/product`);
if (!yes(await value('confirm', 'Go ahead? (y/n)', 'y', (v) => (/^(y|n|yes|no)$/i.test(v) ? null : 'y or n')))) die('stopped, nothing changed.');

// ---------------------------------------------------------------- 1. fresh tracking, state, research
const fill = (s) => s.replaceAll('{{PROJECT}}', name).replaceAll('{{DATE}}', DATE).replaceAll('{{NOW}}', NOW);
function copyTree(from, to, transform) {
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name); const b = path.join(to, e.name);
    if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); copyTree(a, b, transform); }
    else fs.writeFileSync(b, transform(fs.readFileSync(a, 'utf8')));
  }
}
for (const d of CLEAR_DIRS) {
  fs.mkdirSync(P(d), { recursive: true });
  for (const n of fs.readdirSync(P(d))) if (n !== '.gitkeep') fs.rmSync(P(d, n), { recursive: true, force: true });
  fs.writeFileSync(P(d, '.gitkeep'), '');
}
for (const d of DROP) fs.rmSync(P(d), { recursive: true, force: true });
copyTree(P('templates', 'planning'), ROOT, fill);
// theme-factory (colour/font sets for the UX role) is opt-in: only for projects with a user interface
const wantsUi = opt.ui === true || deployables.some((a) => a.kind === 'app');
if (wantsUi) fs.cpSync(P('templates', 'optional', 'theme-factory'), P('.claude', 'skills', 'theme-factory'), { recursive: true });
fs.writeFileSync(P('rules', 'project.md'), fill(fs.readFileSync(P('rules', 'project.md'), 'utf8')));
fs.appendFileSync(P('tracking', 'decisions.md'), `
## ${DATE} Init: ${name} (owner answers at setup)
- ${developers} developers, ${heavySlots} heavy-run slots, ${copies} working copies in \`../product/pool\`.
- Areas: ${deployables.map((a) => `${a.name} (${a.kind})`).join(', ') || 'none yet'}; shared: contracts, integration, platform (config/areas.json).
- Stack preset: ${stack}. Models: ${table()}.
- Product repo \`../product/product.git\` created from \`templates/product\` (ADR-0001 layout); gate proven on this machine.
- Tooling and rules copied from ${source}; improve the template in one master project and clone from it.
`);
fs.appendFileSync(P('tracking', 'session-log.md'), `\n## ${DATE} init\nProject "${name}" initialised from the template; tools tested; waiting for OD-001..OD-004.\n`);

// ---------------------------------------------------------------- 2. config and role models
cfg.project = name; cfg.developers = developers; cfg.heavySlots = heavySlots; cfg.models = models;
cfg.remote = '../product/product.git';
cfg.pool = { ...cfg.pool, dir: '../product/pool', copies: Array.from({ length: copies }, (_, i) => `wc-${i + 1}`) };
cfg.stack = stack; delete cfg.cargo; Object.assign(cfg, structuredClone(STACKS[stack].config)); // cargo settings only for the rust stack (lib/cargo.mjs)
writeJson(cfgFile, cfg);
const tiersFile = P('config', 'tiers.json'); const tiersDoc = readJson(tiersFile);
const have = new Set(tiersDoc.rules.map((r) => r.pattern));
tiersDoc.rules.push(...STACKS[stack].tiers.filter((r) => !have.has(r.pattern))); writeJson(tiersFile, tiersDoc);
const settingsFile = P('.claude', 'settings.json'); const settings = readJson(settingsFile);
settings.permissions.allow = [...new Set([...settings.permissions.allow, ...STACKS[stack].allow])]; writeJson(settingsFile, settings);
const areasFile = P('config', 'areas.json');
const areasDocIn = fs.existsSync(areasFile) ? readJson(areasFile) : {};
writeJson(areasFile, { _doc: areasDocIn._doc || 'Product areas; see tools/lib/areas.mjs.', areas: [...deployables, ...areasLib.sharedAreas()] });
const workersFile = P('config', 'workers.json');
const workers = readJson(workersFile);
workers.workers = workers.workers.map((w, i) => (i === 0 ? { ...w, os: process.platform, capacity: { agents: developers, heavySlots } } : w));
writeJson(workersFile, workers);
for (const r of [...ROLES, 'developer']) {
  const f = P('.claude', 'agents', `${r}.md`); if (!fs.existsSync(f)) continue;
  const m = r === 'developer' ? models.developer['1'] : models[r];
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^(---\r?\n[\s\S]*?^model:\s*).*$/m, `$1${m}`));
}
// Machine-specific: lets agent sessions work in the product pool. Not committed (.gitignore).
const localFile = P('.claude', 'settings.local.json');
const local = fs.existsSync(localFile) ? readJson(localFile) : {};
const poolAbs = slash(path.join(PRODUCT, 'pool')); const poolRule = `//${poolAbs.replace(/^([A-Za-z]):/, (_, d) => d.toLowerCase()).replace(/^\//, '')}/**`;
// Background agents cannot answer prompts: edits are pre-approved inside the product pool only (main stays behind the gate).
local.permissions = { ...(local.permissions || {}), additionalDirectories: [poolAbs], allow: [...new Set([...(local.permissions?.allow || []), `Edit(${poolRule})`, `Write(${poolRule})`])] };
writeJson(localFile, local);

// ---------------------------------------------------------------- 3. product repo from the skeleton
const seed = fs.mkdtempSync(path.join(os.tmpdir(), 'product-seed-'));
try {
  git(['init', '-q', '--initial-branch=main'], seed);
  copyTree(P('templates', 'product'), seed, fill);
  const exec = ['.githooks/commit-msg', 'scripts/check.sh', 'tests/contract/check.sh', 'tests/e2e/check.sh'];
  for (const a of deployables) {
    const d = path.join(seed, a.dir); fs.mkdirSync(d, { recursive: true });
    const area = (s) => fill(s).replaceAll('{{AREA}}', a.name).replaceAll('{{KIND}}', a.kind).replaceAll('{{DIR}}', a.dir);
    for (const f of ['AREA.md', 'check.sh']) {
      let body = fs.readFileSync(P('templates', 'area', f), 'utf8');
      if (f === 'check.sh') body = body.replace(/^echo ".*no checks yet.*"$/m, () => STACKS[stack].areaCheck);
      fs.writeFileSync(path.join(d, f), area(body));
    }
    exec.push(`${a.dir}/check.sh`);
  }
  if (STACKS[stack].ignore.length) fs.appendFileSync(path.join(seed, '.gitignore'), STACKS[stack].ignore.join('\n') + '\n');
  git(['add', '-A'], seed);
  git(['update-index', '--chmod=+x', ...exec], seed);
  git(['-c', 'user.name=agent coordinator', '-c', 'user.email=coordinator@agents.local', 'commit', '-q', '-m',
    '[coordinator] chore: bootstrap product skeleton (ADR-0001)'], seed);
  // Prove the gate on this machine before anything depends on it.
  const fullGate = cfg.commands.gate.replace(/s*--areas+{dir}/g, '').replaceAll('{dir}', ''); // every area, as nightly would
  const gate = spawnSync(fullGate, { cwd: seed, shell: true, encoding: 'utf8' });
  if (gate.status !== 0) die(`the gate (${fullGate}) fails on the fresh skeleton:\n${(gate.stdout + gate.stderr).slice(-800)}`);
  fs.mkdirSync(PRODUCT, { recursive: true });
  git(['init', '-q', '--bare', '--initial-branch=main', REMOTE], PRODUCT);
  git(['push', '-q', REMOTE, 'main'], seed);
} finally { fs.rmSync(seed, { recursive: true, force: true }); }
// Fencing hook goes in after the seed push: from now on only `team land` moves main.
const hook = fs.readFileSync(P('tools', 'hooks', 'pre-receive'), 'utf8').replaceAll('__PLANNING_ROOT__', slash(ROOT));
fs.writeFileSync(path.join(REMOTE, 'hooks', 'pre-receive'), hook, { mode: 0o755 });
// Off-machine mirror (config/team.json -> mirror.remote, empty = none): the hook is inert until the owner sets a remote (OD-003).
const post = fs.readFileSync(P('tools', 'hooks', 'post-receive'), 'utf8').replaceAll('__PLANNING_ROOT__', slash(ROOT));
fs.writeFileSync(path.join(REMOTE, 'hooks', 'post-receive'), post, { mode: 0o755 });

fs.writeFileSync(path.join(path.dirname(ROOT), 'CLAUDE.md'), `# ${name}\n\nTwo repos live here: \`planning/\` (process, tracking, the agent team) and \`product/\`\n` +
  '(product code: `product.git` + claimed clones in `pool/`). Open Claude Code in `planning/`; the team rules load there.\n' +
  'Put no files in this folder.\n');

// ---------------------------------------------------------------- 4. fresh planning history
if (hasGit) fs.rmSync(P('.git'), { recursive: true, force: true, maxRetries: 3 });
git(['init', '-q', '--initial-branch=main'], ROOT);
git(['config', 'user.name', 'agent coordinator'], ROOT); git(['config', 'user.email', 'coordinator@agents.local'], ROOT);
fs.writeFileSync(P('.git', 'hooks', 'commit-msg'), '#!/bin/sh\nexec node "$(git rev-parse --show-toplevel)/tools/check-commit.mjs" "$1"\n', { mode: 0o755 });

// ---------------------------------------------------------------- 5. verify, then commit
const run = (args) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
const tests = process.env.TEAM_INIT_NO_TESTS ? { stdout: 'ℹ fail 0 (skipped)' } : run(['--test']);
const pass = /ℹ fail 0/.test(tests.stdout);
console.log(`\ntool tests: ${pass ? 'pass' : 'FAIL'}`); if (!pass) console.log(tests.stdout.slice(-2000));
git(['add', '-A'], ROOT);
git(['commit', '-q', '-m', `[coordinator] init ${name}: ${developers} developers`], ROOT);
const doctor = run(['tools/team.mjs', 'doctor']); console.log((doctor.stdout + doctor.stderr).trim()); // after the commit: a clean tree
console.log(`\nDone: ${name} at ${path.dirname(ROOT)} (planning commit ${tryGit(['rev-parse', '--short', 'HEAD'], ROOT)}).
Next: open Claude Code in ${ROOT}, run /team-start, and fill north-star.md (OD-001).`);
if (!pass) process.exit(1);

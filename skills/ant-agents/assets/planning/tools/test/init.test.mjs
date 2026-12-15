// init: a copy of this planning repo becomes a fresh project with its own product repo; nothing from the source
// project's tracking carries over; answers come from piped input and flags.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fixturePlan } from './helpers/plan.mjs';

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test('init: new project from a copy, answers piped, product created, tracking fresh', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'init-test-'));
  try {
    const planning = path.join(parent, 'acme-app', 'planning');
    fixturePlan(planning);
    fs.writeFileSync(path.join(planning, 'tracking', 'notes', 'T-999.md'), 'old project note');
    fs.appendFileSync(path.join(planning, 'tracking', 'decisions.md'), '\n## 2026-01-01 Product moved out of the planning folder\n'); // source history
    // no terminal and no answers: refuses instead of silently taking every default (an agent must ask the owner)
    const silent = spawnSync(process.execPath, ['tools/init.mjs'], { cwd: planning, input: '', encoding: 'utf8' });
    assert.notEqual(silent.status, 0); assert.match(silent.stderr, /ask the owner/);
    assert.ok(!fs.existsSync(path.join(parent, 'acme-app', 'product')), 'nothing created');
    // answers: name (default = folder), developers, heavy slots, copies (default), change models, 2 roles changed…
    const answers = ['', '2', '1', '', '', '', 'y', 'opus', '', '', '', '', '', '', '', 'opus', 'y'].join('\n');
    const r = spawnSync(process.execPath, ['tools/init.mjs'], { cwd: planning, input: answers, encoding: 'utf8',
      env: { ...process.env, TEAM_INIT_NO_TESTS: '1' } });
    assert.equal(r.status, 0, r.stdout + r.stderr);

    const cfg = JSON.parse(fs.readFileSync(path.join(planning, 'config', 'team.json'), 'utf8'));
    assert.equal(cfg.project, 'acme-app');
    assert.equal(cfg.developers, 2); assert.equal(cfg.heavySlots, 1);
    assert.deepEqual(cfg.pool.copies, ['wc-1', 'wc-2', 'wc-3', 'wc-4']);
    assert.equal(cfg.models.coordinator, 'opus'); assert.equal(cfg.models.developer['2'], 'opus');
    assert.match(fs.readFileSync(path.join(planning, '.claude', 'agents', 'coordinator.md'), 'utf8'), /^model: opus$/m);
    const areas = JSON.parse(fs.readFileSync(path.join(planning, 'config', 'areas.json'), 'utf8')).areas.map((a) => a.name);
    assert.deepEqual(areas, ['web', 'api', 'contracts', 'integration', 'platform'], 'default areas + shared ones');

    assert.ok(!fs.existsSync(path.join(planning, 'tracking', 'notes', 'T-999.md')), 'old notes removed');
    const decisions = fs.readFileSync(path.join(planning, 'tracking', 'decisions.md'), 'utf8');
    assert.match(decisions, /Init: acme-app/);
    assert.doesNotMatch(decisions, /Product moved out of the planning folder/, 'source project history not carried');
    assert.doesNotMatch(fs.readFileSync(path.join(planning, 'tracking', 'tasks.jsonl'), 'utf8'), /\{\{/);

    const local = JSON.parse(fs.readFileSync(path.join(planning, '.claude', 'settings.local.json'), 'utf8'));
    assert.equal(path.resolve(local.permissions.additionalDirectories[0]), path.join(parent, 'acme-app', 'product', 'pool'));

    assert.equal(local.permissions.allow.length, 2);
    for (const rule of local.permissions.allow) assert.match(rule, /^(Edit|Write)\(\/\/[^:]+\/acme-app\/product\/pool\/\*\*\)$/, 'edits pre-approved in the pool only');

    const remote = path.join(parent, 'acme-app', 'product', 'product.git');
    assert.match(git(['--git-dir', remote, 'log', '--oneline', 'main'], parent), /bootstrap product skeleton/);
    assert.match(git(['--git-dir', remote, 'show', 'main:README.md'], parent), /^# acme-app \(product\)/);
    assert.match(git(['--git-dir', remote, 'ls-tree', 'main', 'scripts/check.sh'], parent), /^100755/);
    const hook = fs.readFileSync(path.join(remote, 'hooks', 'pre-receive'), 'utf8');
    assert.ok(hook.includes(planning.replace(/\\/g, '/')) && !hook.includes('__PLANNING_ROOT__'));
    const post = fs.readFileSync(path.join(remote, 'hooks', 'post-receive'), 'utf8');
    assert.ok(post.includes(planning.replace(/\\/g, '/')) && !post.includes('__PLANNING_ROOT__'), 'mirror hook installed, inert without mirror.remote');

    assert.match(fs.readFileSync(path.join(parent, 'acme-app', 'CLAUDE.md'), 'utf8'), /Open Claude Code in `planning\/`/);
    assert.equal(git(['rev-list', '--count', 'HEAD'], planning), '1', 'fresh planning history, one commit');
    assert.equal(git(['status', '--porcelain'], planning), '');
    assert.match(r.stdout, /doctor: all clear/);

    const again = spawnSync(process.execPath, ['tools/init.mjs', '--yes'], { cwd: planning, encoding: 'utf8' });
    assert.notEqual(again.status, 0); assert.match(again.stderr, /already initialised/);
  } finally { fs.rmSync(parent, { recursive: true, force: true, maxRetries: 3 }); }
});

test('init: --profile and --stack flags (node preset): team size, allow-list, tier lines, area check, gitignore, no cargo', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'init-stack-'));
  try {
    const planning = path.join(parent, 'shop', 'planning');
    fixturePlan(planning);
    const r = spawnSync(process.execPath, ['tools/init.mjs', '--profile', 'lean', '--stack', 'node', '--areas', 'web:app', '--yes'],
      { cwd: planning, encoding: 'utf8', env: { ...process.env, TEAM_INIT_NO_TESTS: '1' } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const cfg = JSON.parse(fs.readFileSync(path.join(planning, 'config', 'team.json'), 'utf8'));
    assert.equal(cfg.developers, 2); assert.equal(cfg.heavySlots, 1); assert.equal(cfg.stack, 'node'); assert.equal(cfg.cargo, undefined);
    const settings = JSON.parse(fs.readFileSync(path.join(planning, '.claude', 'settings.json'), 'utf8'));
    assert.ok(settings.permissions.allow.includes('Bash(npm test:*)'));
    assert.ok(!settings.permissions.allow.some((a) => a.startsWith('Bash(cargo')));
    const tiers = JSON.parse(fs.readFileSync(path.join(planning, 'config', 'tiers.json'), 'utf8'));
    assert.ok(tiers.rules.some((x) => /package-lock\.json/.test(x.pattern) && x.tier === 2 && x.area === 'deps'));
    const remote = path.join(parent, 'shop', 'product', 'product.git');
    assert.match(git(['--git-dir', remote, 'show', 'main:apps/web/check.sh'], parent), /npm test --silent/);
    assert.match(git(['--git-dir', remote, 'show', 'main:.gitignore'], parent), /node_modules\//);
    // an unknown stack or profile is refused, nothing created
    const fresh = path.join(parent, 'other', 'planning'); fixturePlan(fresh);
    for (const flags of [['--stack', 'cobol'], ['--profile', 'huge']]) {
      const bad = spawnSync(process.execPath, ['tools/init.mjs', ...flags, '--yes'], { cwd: fresh, encoding: 'utf8' });
      assert.notEqual(bad.status, 0, flags.join(' ')); assert.match(bad.stderr, /one of/);
      assert.ok(!fs.existsSync(path.join(parent, 'other', 'product')), 'nothing created');
    }
  } finally { fs.rmSync(parent, { recursive: true, force: true }); }
});

test('init: theme-factory is opt-in (app area or --ui); webapp-testing is gone', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'init-ui-'));
  try {
    const skills = (n) => path.join(parent, n, 'planning', '.claude', 'skills');
    const make = (n, extra) => { const pl = path.join(parent, n, 'planning'); fixturePlan(pl);
      const r = spawnSync(process.execPath, ['tools/init.mjs', ...extra, '--yes'], { cwd: pl, encoding: 'utf8', env: { ...process.env, TEAM_INIT_NO_TESTS: '1' } });
      assert.equal(r.status, 0, r.stdout + r.stderr); };
    make('ui', ['--areas', 'web:app']); make('api', ['--areas', 'api:service']); make('forced', ['--areas', 'api:service', '--ui']);
    assert.ok(fs.existsSync(path.join(skills('ui'), 'theme-factory', 'SKILL.md')), 'app area gets it');
    assert.ok(fs.existsSync(path.join(skills('ui'), 'theme-factory', 'LICENSE.txt')), 'licence kept beside it');
    assert.ok(!fs.existsSync(path.join(skills('api'), 'theme-factory')), 'service-only: none');
    assert.ok(fs.existsSync(path.join(skills('forced'), 'theme-factory')), '--ui forces it');
    for (const n of ['ui', 'api']) assert.ok(!fs.existsSync(path.join(skills(n), 'webapp-testing')));
    assert.ok(fs.existsSync(path.join(skills('api'), 'ux-spec', 'SKILL.md')));
  } finally { fs.rmSync(parent, { recursive: true, force: true }); }
});

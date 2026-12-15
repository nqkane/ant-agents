// Memory layers: start-context budget is enforced, archive moves dated pages and done epics (never deletes),
// find reaches the archive with capped output, the roll-up clock is checked. Runs on a throwaway planning folder: code,
// rules and live budgets from this repo, tracking/state/research from tools/test/fixtures/planning (D-089), so nothing
// the team writes (tasks, reviews, epics) can turn it red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixturePlan } from './helpers/plan.mjs';

const old = (f, days) => { const t = new Date(Date.now() - days * 864e5); fs.utimesSync(f, t, t); };

test('memory: budgets, archive of dated pages and done epics, capped find, roll-up clock', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-test-'));
  const team = (...a) => spawnSync(process.execPath, ['tools/team.mjs', ...a], { cwd: root, encoding: 'utf8', env: { ...process.env, TEAM_STATE_DIR: path.join(root, 'state', 'store') } });
  try {
    fixturePlan(root);
    const tasksF = path.join(root, 'tracking', 'tasks.jsonl');
    // the copy checks only its own files: no host folders (cargo configRoots); the live budgets stay as they are
    const cfg0F = path.join(root, 'config', 'team.json'); const cfg0 = JSON.parse(fs.readFileSync(cfg0F, 'utf8'));
    cfg0.cargo = { ...cfg0.cargo, configRoots: [] };
    fs.writeFileSync(cfg0F, JSON.stringify(cfg0));
    assert.match(team('doctor').stdout, /doctor: all clear/);

    // the copy really runs on the fixture list: a row in progress with no agent is what turns doctor red
    const fixture = fs.readFileSync(tasksF, 'utf8');
    fs.writeFileSync(tasksF, fixture.replace('"status":"to-do"', '"status":"in-progress"').replace('"id":"T-002"', '"id":"T-902"'));
    assert.match(team('doctor').stdout, /T-902 in-progress but no running agent/);
    fs.writeFileSync(tasksF, fixture);

    // live budgets are enforced on the fixture copy too: one entry over the decisions budget is flagged
    // (an entry = a `## ` block, the unit archive trims; bullets are not entries: D-074 R1)
    const decF = path.join(root, 'tracking', 'decisions.md'); const dec = fs.readFileSync(decF, 'utf8');
    fs.writeFileSync(decF, `${dec}${'- bullet\n'.repeat(cfg0.budgets.decisionsEntries + 1)}`);
    assert.doesNotMatch(team('doctor').stdout, /decisions\.md: \d+ entries > /, 'bullets are not entries');
    fs.writeFileSync(decF, `${dec}${'## entry\n'.repeat(cfg0.budgets.decisionsEntries + 1)}`);
    assert.match(team('doctor').stdout, /decisions\.md: \d+ entries > /);
    fs.writeFileSync(decF, dec);

    // start context over budget is flagged, per role
    const cfgF = path.join(root, 'config', 'team.json'); const cfg = JSON.parse(fs.readFileSync(cfgF, 'utf8'));
    cfg.budgets.startContextKB = { default: 20, developer: 5 }; fs.writeFileSync(cfgF, JSON.stringify(cfg));
    assert.match(team('doctor').stdout, /developer reads [\d.]+ KB at start > 5 KB/);
    assert.match(team('context').stdout, /developer .* OVER/);
    cfg.budgets.startContextKB = { default: 20, coordinator: 30 }; fs.writeFileSync(cfgF, JSON.stringify(cfg));

    // dated pages: newest kept, old ones moved; done epic moved, open epic kept
    const rev = path.join(root, 'tracking', 'reviews');
    for (let i = 1; i <= 4; i++) { const f = path.join(rev, `R-2026-10-0${i}.md`); fs.writeFileSync(f, `review ${i} marker-zeta`); old(f, 40 - i); }
    const ep = path.join(root, 'tracking', 'epics');
    fs.writeFileSync(path.join(ep, 'E-01.md'), '# E-01 Sign-up\nStatus: done\n'); old(path.join(ep, 'E-01.md'), 30);
    fs.writeFileSync(path.join(ep, 'E-02.md'), '# E-02 Billing\nStatus: in progress\n'); old(path.join(ep, 'E-02.md'), 30);
    const a = team('archive'); assert.equal(a.status, 0, a.stderr);
    assert.deepEqual(fs.readdirSync(rev).filter((n) => n !== '.gitkeep').sort(), ['R-2026-10-03.md', 'R-2026-10-04.md']);
    assert.ok(fs.existsSync(path.join(root, 'archive', 'reviews', 'R-2026-10-01.md')), 'moved, not deleted');
    assert.ok(fs.existsSync(path.join(root, 'archive', 'epics', 'E-01.md')) && fs.existsSync(path.join(ep, 'E-02.md')));

    // find: reaches the archive, output capped
    const f = team('find', 'marker-zeta', '--max', '2').stdout;
    assert.equal(f.split('\n').filter((l) => l.includes('marker-zeta')).length, 2);
    assert.match(f, /\(2 more/);
    assert.match(team('find', 'Sign-up', '--in', 'archive').stdout, /archive\/epics\/E-01\.md:1:/);
    assert.match(team('find', 'Sign-up', '--in', 'live').stdout, /no hits/);

    // roll-up clock
    const br = path.join(root, 'state', 'BRIEF.md');
    fs.writeFileSync(br, fs.readFileSync(br, 'utf8').replace(/^Last roll-up: .*$/m, 'Last roll-up: 2020-01-01'));
    assert.match(team('doctor').stdout, /roll-up due/);
    fs.rmSync(br); assert.match(team('doctor').stdout, /BRIEF\.md missing/);
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
});

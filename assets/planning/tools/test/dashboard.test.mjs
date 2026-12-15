// Dashboard panels (T-004): backlog from tracking/epics/, owner waits from tracking/owner-decisions.md.
// Run: node --test tools/test/   (no packages, no network)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fixturePlan, FIXTURE } from './helpers/plan.mjs';
import { parseEpic, openDecisions, epicsPanel, decisionsPanel, STATUS_WORDS } from '../lib/dashboard.mjs';

const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const EPIC = `# E-09 Toy epic (sprints 1-2)

Intro text with a | pipe | that is not a story.

## Sprint 1: First things

Planned load: 2 of 4 days

| ID | Epic | Story | Days | Done when |
| --- | --- | --- | ---: | --- |
| ACM-01 (done, 0.5 d) | FND | Workspace | 0.5 | builds |
| ACM-05 (in progress, T-003) | KRN | GEOKIT <build> & cache | 1.5 | box |
| ACM-07 | KRN | Tessellation | 0.5 | mesh |

## Sprint 2: Later

| ID | Epic | Story | Days | Done when |
| --- | --- | --- | ---: | --- |
| ACM-08 (ready, 4th, flex) | IO | STEP export | 0.5 | opens |

## Notes
| ACM-99 | X | not in a sprint | 1 | - |
`;

test('dashboard: epic file → sprints with story IDs and status', () => {
  const e = parseEpic(EPIC, 'E-09-toy');
  assert.equal(e.id, 'E-09'); assert.equal(e.title, 'Toy epic (sprints 1-2)');
  assert.deepEqual(e.sprints.map((s) => s.title), ['Sprint 1: First things', 'Sprint 2: Later']);
  assert.equal(e.sprints[0].load, '2 of 4 days');
  assert.deepEqual(e.sprints[0].stories.map((s) => [s.id, s.status, s.note]),
    [['ACM-01', 'done', '0.5 d'], ['ACM-05', 'in progress', 'T-003'], ['ACM-07', 'planned', '']]);
  assert.deepEqual(e.sprints[1].stories.map((s) => [s.id, s.status, s.area, s.title]), [['ACM-08', 'ready', 'IO', 'STEP export']]);
  assert.ok(!JSON.stringify(e).includes('ACM-99'), 'a row outside a sprint section is not a sprint story');
  assert.equal(parseEpic('# E-00 Overview\n\n| FND | Foundation |\n', 'E-00').sprints.length, 0);
});

test('dashboard: only open owner decisions, with their text', () => {
  const md = `# Owner decisions\n\n## OD-001 Done one\nStatus: decided 2026-12-04\n\n## OD-002 Waiting <one>\nStatus: open\nRecommendation: (b).\n\n## OD-003 Closed\nStatus: closed, no action\n\n## OD-004 Reopened later\nStatus: Open\n\n## OD-005 Opened-by-name\nStatus: opening soon\n`;
  const o = openDecisions(md);
  assert.deepEqual(o.map((x) => x.id), ['OD-002', 'OD-004']);
  assert.equal(o[0].title, 'Waiting <one>'); assert.equal(o[0].body, 'Recommendation: (b).');
  const html = decisionsPanel(o, esc);
  assert.match(html, /Open owner decisions \(2\)/); assert.match(html, /Waiting &lt;one&gt;/); assert.doesNotMatch(html, /<one>/);
  assert.match(decisionsPanel([], esc), /None open/);
});

test('dashboard: backlog panel escapes, opens active sprints, links live tasks', () => {
  const html = epicsPanel([parseEpic(EPIC, 'E-09')], esc, { 'ACM-05': ['T-003 in-progress'] });
  assert.match(html, /GEOKIT &lt;build&gt; &amp; cache/); assert.doesNotMatch(html, /<build>/);
  assert.match(html, /<details class="sp" open><summary><b>Sprint 1/);
  assert.match(html, /<details class="sp" open><summary><b>Sprint 2/, 'a ready story makes the sprint active');
  assert.match(html, /T-003 in-progress/);
  assert.match(epicsPanel([], esc), /No epic files/);
});

test('dashboard: OD headers without a title or with a colon (T-013 m1, m2)', () => {
  const md = `## OD-012\nStatus: open\nNo title line.\n\n## OD-011: Colon title\nStatus: open\n\n## OD-013 \t\nStatus: open\n`;
  const o = openDecisions(md);
  assert.deepEqual(o.map((x) => [x.id, x.title]), [['OD-012', ''], ['OD-011', 'Colon title'], ['OD-013', '']]);
  assert.equal(o[0].body, 'No title line.');
});

test('dashboard: story status is case-insensitive; done/accepted sprints stay closed (T-013 m3)', () => {
  const md = `# E-09 T\n\n## Sprint 1: A\n\n| ACM-01 (Done) | FND | x | 1 | - |\n| ACM-02 (accepted) | FND | y | 1 | - |\n| ACM-03 (Planned) | FND | z | 1 | - |\n\n## Sprint 2: B\n\n| ACM-04 (In Progress, T-1) | FND | w | 1 | - |\n`;
  const e = parseEpic(md, 'E-09');
  assert.deepEqual(e.sprints.flatMap((s) => s.stories.map((x) => x.status)), ['done', 'accepted', 'planned', 'in progress']);
  const html = epicsPanel([e], esc);
  assert.match(html, /<details class="sp"><summary><b>Sprint 1/, 'only done/accepted/planned: closed');
  assert.match(html, /<details class="sp" open><summary><b>Sprint 2/);
  assert.match(html, /<span class="st ok">done<\/span>/);
  assert.match(html, /<span class="st go">in progress<\/span>/);
});

test('dashboard: bold story IDs and lowercase sprint headings parse (T-013 m4)', () => {
  const md = `# E-09 T\n\n## sprint 3: lower\n\n| **ACM-01** (done) | FND | bold | 1 | - |\n| **ACM-02** | FND | plain bold | 1 | - |\n`;
  const e = parseEpic(md, 'E-09');
  assert.deepEqual(e.sprints.map((s) => s.title), ['sprint 3: lower']);
  assert.deepEqual(e.sprints[0].stories.map((s) => [s.id, s.status, s.title]), [['ACM-01', 'done', 'bold'], ['ACM-02', 'planned', 'plain bold']]);
});

// The seven real row shapes the old parser dropped (status parenthesis holding more parentheses), by name (D-089).
const NESTED = ['ACM-15', 'ACM-22', 'ACM-24', 'ACM-25', 'ACM-26', 'ACM-30', 'ACM-84'];
const FIXTURE_EPICS = path.join(FIXTURE, 'tracking', 'epics');

test('dashboard: status parentheses run to the last ")" of the first cell; known status word found inside (D-089)', () => {
  const e = parseEpic(fs.readFileSync(path.join(FIXTURE_EPICS, 'E-01-fixture.md'), 'utf8'), 'E-01');
  const st = Object.fromEntries(e.sprints.flatMap((s) => s.stories).map((s) => [s.id, s]));
  assert.deepEqual(Object.keys(st), [...NESTED, 'ACM-40', 'ACM-41']);
  assert.deepEqual(NESTED.map((id) => st[id].status), ['done', 'done', 'done', 'accepted', 'done', 'done', 'owner-only']);
  assert.equal(st['ACM-15'].note, 'done 2026-12-08: T-107, T-325; (d) checked by hand on 50420f7', 'note keeps the whole text, in order');
  assert.match(st['ACM-24'].note, /^D-061; Q-021; done 2026-12-07: \(a\)-\(g\) accepted, T-191/, 'emphasis removed, order kept');
  assert.equal(st['ACM-84'].note, 'uncounted; OD-013 (b): before the v0.1 tag, ACM-34; git pin until then', 'unknown status: first part, as before');
  assert.deepEqual([st['ACM-40'].status, st['ACM-40'].note, st['ACM-40'].title], ['in review', 'T-900', 'whole row bold']);
  assert.equal(st['ACM-41'].status, 'planned');
  assert.equal(st['ACM-30'].area, 'AGT'); assert.match(st['ACM-30'].title, /^acme mcp skeleton/);
  assert.deepEqual(e.unparsed, ['ACM-77'], 'a row that starts like a story but does not parse is reported');
  const words = (p) => parseEpic(`# E-09 T\n\n## Sprint 1: a\n\n| ACM-01 (${p}) | FND | x | 1 | - |\n`, 'E-09').sprints[0].stories[0];
  assert.equal(words('already planned-ish, T-1').status, 'already planned-ish', 'word boundary: no known word inside other words');
  assert.equal(words('T-1; *Accepted* 2026-12-01').status, 'accepted', 'case and emphasis ignored');
  assert.equal(words('T-1; ready, then done').status, 'ready', 'the earliest known word wins');
});

test('dashboard: every known status word is found when it is not the first comma part (T-381 m1: "in review" pinned)', () => {
  // as the first part an unknown word shows as written anyway, so only a later position proves the word is known
  const at = (p) => parseEpic(`# E-09 T\n\n## Sprint 1: a\n\n| ACM-01 (${p}) | FND | x | 1 | - |\n`, 'E-09').sprints[0].stories[0];
  assert.deepEqual(STATUS_WORDS, ['done', 'accepted', 'in progress', 'in review', 'ready', 'planned'], 'the one list');
  for (const w of STATUS_WORDS) assert.equal(at(`T-1; **${w}** 2026-12-08`).status, w, w);
  assert.equal(at('T-900; In  Review').status, 'in review', 'two words, case and spacing ignored');
});

test('dashboard: the command renders both panels from fixture sources only, the exact stories shown (D-089)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-test-'));
  try {
    const plan = fixturePlan(path.join(tmp, 'planning'), { dirs: ['tools', 'config'] });
    fs.mkdirSync(path.join(plan, 'state'), { recursive: true });
    // a synthetic task tied to a story: its link must reach the page (T-013 m5, team.mjs byStory wiring)
    fs.appendFileSync(path.join(plan, 'tracking', 'tasks.jsonl'), `${JSON.stringify({ id: 'T-998', title: 'synthetic', story: 'ACM-24', status: 'to-do' })}\n`);
    const env = { ...process.env, TEAM_STATE_DIR: path.join(tmp, 'store') };
    const r = spawnSync(process.execPath, ['tools/team.mjs', 'dashboard'], { cwd: plan, encoding: 'utf8', env });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /^1 story rows not understood: ACM-77$/m, 'drift is reported on stderr, exit code unchanged');
    const html = fs.readFileSync(path.join(plan, 'dashboard.html'), 'utf8');
    assert.match(html, /Open owner decisions \(4\)/);
    assert.deepEqual(html.match(/<div class="od" id="OD-\d+">/g).map((x) => /OD-\d+/.exec(x)[0]), ['OD-001', 'OD-002', 'OD-003', 'OD-004']);
    assert.match(html, /<h1>Backlog<\/h1>/);
    const shown = [...html.matchAll(/<li><span class="st [a-z]+">[^<]*<\/span> <b>([A-Z]+-\d+)<\/b>/g)].map((m) => m[1]);
    assert.deepEqual(shown, [...NESTED, 'ACM-40', 'ACM-41', 'ACM-94'], 'every sprint row shown, in file order');
    for (const id of ['ACM-77', 'ACM-93', 'ACM-98']) assert.ok(!html.includes(`<b>${id}</b>`), `${id} is not a sprint story`);
    assert.deepEqual([...html.matchAll(/<summary><b>(Sprint \d+)/g)].map((m) => m[1]), ['Sprint 1', 'Sprint 2', 'Sprint 9']);
    assert.match(html, /<details class="sp"><summary><b>Sprint 1/, 'done/accepted only: the sprint closes');
    assert.match(html, /<details class="sp" open><summary><b>Sprint 2/, 'owner-only and in review keep it open');
    assert.match(html, /<b>ACM-24<\/b>[^<]*<small>[^<]*<\/small>[^<]*<small>· T-998 to-do/, 'task link shown on its story');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('dashboard: IDs inside a status keep their case (T-026)', () => {
  const md = `# E-09 T\n\n## Sprint 1: a\n\n| ACM-84 (Owner-only; OD-013 open, T-003) | FND | gated | 1 | - |\n| ACM-85 (In Progress) | FND | plain | 1 | - |\n`;
  const st = parseEpic(md, 'E-09').sprints[0].stories;
  assert.deepEqual(st.map((s) => [s.status, s.note]), [['owner-only; OD-013 open', 'T-003'], ['in progress', '']]);
  assert.match(epicsPanel([parseEpic(md, 'E-09')], esc), /owner-only; OD-013 open/);
});

test('dashboard: " : " and "- " separators after an ID are not part of the title (T-026)', () => {
  const od = (h) => openDecisions(`## ${h}\nStatus: open\n`).map((x) => [x.id, x.title]);
  assert.deepEqual(od('OD-012 : Spaced colon'), [['OD-012', 'Spaced colon']]);
  assert.deepEqual(od('OD-012 - Dashed'), [['OD-012', 'Dashed']]);
  assert.deepEqual(od('OD-012- Tight dash'), [['OD-012', 'Tight dash']]);
  assert.deepEqual(od('OD-012 – En dash'), [['OD-012', 'En dash']]);
  assert.deepEqual(od('OD-012 -5 degrees: keep'), [['OD-012', '-5 degrees: keep']], 'a dash with no space after it is title text');
  assert.deepEqual(od('OD-012 Plain - with: both inside'), [['OD-012', 'Plain - with: both inside']]);
  assert.deepEqual(od('OD-012-13 not an OD header'), []);
  assert.deepEqual(od('OD-012 :'), [['OD-012', '']]);
  for (const h of ['E-09 : Toy', 'E-09: Toy', 'E-09 - Toy', 'E-09 Toy']) {
    const e = parseEpic(`# ${h}\n`, 'f'); assert.deepEqual([e.id, e.title], ['E-09', 'Toy'], h);
  }
});

test('dashboard: whole-row bold and *ID* rows are kept, without the markers (T-026)', () => {
  const md = `# E-09 T\n\n## Sprint 1: a\n\n| **ID** | **Epic** | **Story** |\n| --- | --- | --- |\n`
    + `| **ACM-01 (done, 0.5 d)** | **FND** | **whole row** | **1** | **-** |\n`
    + `| **ACM-02** (ready) | **FND** | **cells bold** | 1 | - |\n`
    + `| *ACM-03* | FND | italic id | 1 | - |\n`
    + `| *ACM-04 (In Progress)* | *FND* | *italic row* | 1 | - |\n`
    + `| __ACM-05__ | __FND__ | __underscores__ | 1 | - |\n`
    + `| ACM-06 | FND | a * b and **part** bold | 1 | - |\n`;
  const st = parseEpic(md, 'E-09').sprints[0].stories;
  assert.deepEqual(st.map((s) => [s.id, s.status, s.note, s.area, s.title]), [
    ['ACM-01', 'done', '0.5 d', 'FND', 'whole row'],
    ['ACM-02', 'ready', '', 'FND', 'cells bold'],
    ['ACM-03', 'planned', '', 'FND', 'italic id'],
    ['ACM-04', 'in progress', '', 'FND', 'italic row'],
    ['ACM-05', 'planned', '', 'FND', 'underscores'],
    ['ACM-06', 'planned', '', 'FND', 'a * b and **part** bold'],
  ]);
});

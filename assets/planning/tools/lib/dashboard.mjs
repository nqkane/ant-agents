// Dashboard panels read from the tracking sources (T-004): the backlog (epics → sprints → stories, from
// tracking/epics/E-*.md) and the owner's waits (open OD-NNN entries in tracking/owner-decisions.md).
// Formats, as written by the product owner and the coordinator:
//   epic file:  "# E-01 title", then "## Sprint N: title", an optional "Planned load: ..." line, and a table whose
//               rows start "| ACM-05 (in progress, T-003) | KRN | story | ..." (ID, cell or whole row may be **bold**,
//               *italic* or __underlined__). The parentheses run to the last ")" of the first cell, so they may hold
//               more parentheses ("(D-061; **done 2026-12-07**: (a)-(g) accepted)"). Status = the earliest known
//               status word (STATUS_CLASS keys) found in them at a word boundary, case and emphasis ignored; none
//               known = the first comma part as written, lowercased except the IDs in it ("owner-only; OD-013 open");
//               no parentheses = "planned". Note = the other comma parts when the status is the whole first part,
//               else the whole parenthesis text (emphasis markers removed). Sprint headings are case-insensitive.
//               A row that starts like a story but does not parse is listed in the epic's `unparsed` (D-089).
//   decisions:  "## OD-NNN title" (also "## OD-NNN: title", "OD-NNN : title", "OD-NNN - title" or no title), then "Status: open|decided|closed ...", then free text.
// Pure functions; team.mjs does the file reading.

const ID = '[A-Z][A-Z0-9]*-\\d+';
// The known story statuses and their badge class: the one list (parser and panel). Anything else shows as written, class go.
const STATUS_CLASS = { done: 'ok', accepted: 'ok', 'in progress': 'go', 'in review': 'go', ready: 'rd', planned: 'pl' };
export const STATUS_WORDS = Object.keys(STATUS_CLASS);
const EM = '(?:\\*{1,3}|_{1,3})?'; // an optional emphasis marker around the ID or the whole first cell
const STORY_ROW = new RegExp(`^\\|\\s*${EM}(${ID})${EM}\\s*(?:\\(([^|]*)\\))?${EM}\\s*\\|([^|]*)\\|([^|]*)\\|`);
const STORY_START = new RegExp(`^\\|\\s*${EM}(${ID})\\b`); // a row that means to be a story (parsed or not)
const ID_SPLIT = new RegExp(`\\b(${ID})\\b`);
/** Lowercase a status but leave the IDs inside it as written. */
const lowerKeepIds = (s) => s.split(ID_SPLIT).map((p, i) => (i % 2 ? p : p.toLowerCase())).join('');
/** A cell that is emphasised as a whole loses its markers; emphasis inside the text stays. */
const plain = (cell) => { const c = cell.trim(); const m = /^(\*{1,3}|_{1,3})([^*_]+)\1$/.exec(c); return m ? m[2].trim() : c; };
// After a heading ID: ":", " : ", " - " or "- " (also an en/em dash) separates the title and is not part of it.
const SEP = '(?:[ \\t]*:|[ \\t]*[-\\u2013\\u2014](?=[ \\t])|(?=[ \\t]|$))[ \\t]*';
const EPIC_H1 = new RegExp(`^#\\s+(?:([A-Z]+-\\d+)${SEP})?(.*)$`);
const OD_H2 = new RegExp(`^##[ \\t]+(OD-\\d+)${SEP}(.*)$`, 'm');

/** The status parenthesis → { status, note } (rule in the header). */
function statusOf(paren = '') {
  const parts = paren.split(',').map((x) => x.trim()).filter(Boolean);
  const bare = paren.replace(/\*+|(?<![A-Za-z0-9])_+|_+(?![A-Za-z0-9])/g, '').replace(/\s+/g, ' ').trim();
  let best = null;
  for (const w of STATUS_WORDS) {
    const m = new RegExp(`(?<![A-Za-z0-9-])${w.replace(' ', '\\s+')}(?![A-Za-z0-9-])`, 'i').exec(bare);
    if (m && (!best || m.index < best.index)) best = { word: w, index: m.index };
  }
  if (!best) return { status: lowerKeepIds(parts[0] || 'planned'), note: parts.slice(1).join(', ') };
  const first = (parts[0] || '').replace(/\*+|_+/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
  return { status: best.word, note: first === best.word ? parts.slice(1).join(', ') : bare };
}

/** One epic file → { id, title, sprints: [{ title, load, stories: [{ id, status, note, area, title }] }], unparsed: [ids] }. */
export function parseEpic(md, file = '') {
  const lines = String(md).split(/\r?\n/);
  const h1 = lines.find((l) => /^# /.test(l)) || `# ${file}`;
  const m = EPIC_H1.exec(h1);
  const epic = { id: m[1] || file, title: m[2].trim(), sprints: [], unparsed: [] };
  let sprint = null;
  for (const l of lines) {
    const s = /^##\s+(Sprint\s+\d+.*)$/i.exec(l);
    if (s) { sprint = { title: s[1].trim(), load: '', stories: [] }; epic.sprints.push(sprint); continue; }
    if (/^##\s/.test(l)) { sprint = null; continue; }
    if (!sprint) continue;
    const load = /^Planned load:\s*(.*)$/.exec(l);
    if (load) { sprint.load = load[1].trim(); continue; }
    const r = STORY_ROW.exec(l);
    if (!r) { const u = STORY_START.exec(l); if (u) epic.unparsed.push(u[1]); continue; }
    sprint.stories.push({ id: r[1], ...statusOf(r[2]), area: plain(r[3]), title: plain(r[4]) });
  }
  return epic;
}

/** Open owner decisions: [{ id, title, status, body }] for every "## OD-NNN" whose Status line starts with "open". */
export function openDecisions(md) {
  const out = [];
  for (const sec of String(md).split(/^(?=## )/m)) {
    const h = OD_H2.exec(sec);
    if (!h) continue;
    const st = /^Status:\s*(.*)$/m.exec(sec);
    if (!st || !/^open\b/i.test(st[1].trim())) continue;
    const body = sec.split(/\r?\n/).slice(1).filter((l) => !/^Status:/.test(l)).join('\n').trim();
    out.push({ id: h[1], title: h[2].trim(), status: st[1].trim(), body });
  }
  return out;
}

const CLOSED = new Set(['planned', 'done', 'accepted']); // a sprint opens only while one of its stories is in none of these
const cls = (s) => STATUS_CLASS[s] || 'go';

/** HTML for the backlog panel. `tasksByStory` maps a story ID to live task IDs. */
export function epicsPanel(epics, esc, tasksByStory = {}) {
  const shown = epics.filter((e) => e.sprints.length);
  if (!shown.length) return '<h1>Backlog</h1><p>No epic files with sprints in tracking/epics/.</p>';
  const sprintHtml = (sp) => {
    const counts = {}; sp.stories.forEach((s) => { counts[s.status] = (counts[s.status] || 0) + 1; });
    const active = sp.stories.some((s) => !CLOSED.has(s.status));
    const sum = Object.entries(counts).map(([k, n]) => `${n} ${esc(k)}`).join(' · ');
    return `<details class="sp"${active ? ' open' : ''}><summary><b>${esc(sp.title)}</b> <small>${sum || 'no stories'}${sp.load ? ` · ${esc(sp.load)}` : ''}</small></summary><ul>${sp.stories.map((s) => {
      const ts = tasksByStory[s.id] || [];
      return `<li><span class="st ${cls(s.status)}">${esc(s.status)}</span> <b>${esc(s.id)}</b> ${esc(s.area)} ${esc(s.title)}${s.note ? ` <small>(${esc(s.note)})</small>` : ''}${ts.length ? ` <small>· ${ts.map(esc).join(', ')}</small>` : ''}</li>`;
    }).join('')}</ul></details>`;
  };
  return `<h1>Backlog</h1>${shown.map((e) => `<section class="ep" id="${esc(e.id)}"><h2>${esc(e.id)} ${esc(e.title)}</h2>${e.sprints.map(sprintHtml).join('')}</section>`).join('')}`;
}

/** HTML for the owner-waits panel. */
export function decisionsPanel(ods, esc) {
  if (!ods.length) return '<h1>Open owner decisions (0)</h1><p>None open.</p>';
  return `<h1>Open owner decisions (${ods.length})</h1>${ods.map((o) => `<div class="od" id="${esc(o.id)}"><b>${esc(o.id)}</b> ${esc(o.title)}${o.body ? `<p>${esc(o.body).replace(/\n/g, '<br>')}</p>` : ''}</div>`).join('')}`;
}

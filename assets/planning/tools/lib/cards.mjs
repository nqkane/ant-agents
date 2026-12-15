// Rule cards: the warm layer between the always-loaded rules and the archive (rules §2).
// A card is a short rules file (rules/cards/<topic>.md) that only some tasks need. Instead of loading it for every
// agent, `team task show` names the cards a task needs, chosen from config/cards.json by the task's area, tier,
// title or story, and `team context --role R` lists the cards a role always reads. Project-neutral; data lives in
// config/cards.json:
//   { "maxLines": 60, "cards": [ { "file": "rules/cards/x.md", "why": "...",
//       "when": { "areas": ["kernel"], "minTier": 2, "title": "regex", "roles": ["security-gate"] } } ] }
// A card applies when ANY of its conditions holds (an empty "when" never applies).

export function load(doc) {
  return (doc?.cards || []).map((c) => ({
    file: c.file, why: c.why || '', when: c.when || {},
    re: c.when?.title ? new RegExp(c.when.title, 'i') : null,
  }));
}

/** Cards a task needs: by its area, its tier, or words in its title or story. */
export function forTask(task, cards) {
  if (!task) return [];
  const text = `${task.title || ''} ${task.story || ''}`;
  return cards.filter((c) => {
    const w = c.when;
    if (w.areas?.length && task.area && w.areas.includes(task.area)) return true;
    if (Number.isInteger(w.minTier) && (task.tier ?? 0) >= w.minTier) return true;
    if (c.re && c.re.test(text)) return true;
    return false;
  });
}

/** Cards a role reads on every run (its warm layer). */
export const forRole = (role, cards) => cards.filter((c) => c.when.roles?.includes(role));

/** Config problems: a card file missing, a card over the line budget, a bad pattern. */
export function problems(doc, exists, lineCount) {
  const out = []; const max = doc?.maxLines ?? 60;
  for (const c of doc?.cards || []) {
    if (!c.file) { out.push('a card has no file'); continue; }
    if (!exists(c.file)) { out.push(`card ${c.file} is missing`); continue; }
    const n = lineCount(c.file); if (n > max) out.push(`card ${c.file} ${n} lines > ${max}: split it or move old lines to archive/`);
    if (c.when?.title) { try { new RegExp(c.when.title, 'i'); } catch { out.push(`card ${c.file}: bad title pattern`); } }
    if (!Object.keys(c.when || {}).length) out.push(`card ${c.file} has no "when": no task will ever read it`);
  }
  return out;
}

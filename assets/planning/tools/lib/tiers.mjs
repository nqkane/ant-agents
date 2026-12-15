// Tier classifier: rules are data (config/tiers.json); this engine is project-neutral.
// A file takes the highest tier among matching rules; a file matching nothing gets unknownTier.
const esc = (c) => c.replace(/[.+^$()|[\]\\]/g, '\\$&');

function body(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      const slash = glob[i + 2] === '/'; re += slash ? '(?:.*/)?' : '.*'; i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const j = glob.indexOf('}', i); if (j < 0) { re += '\\{'; continue; }
      re += `(?:${glob.slice(i + 1, j).split(',').map(body).join('|')})`; i = j;
    } else re += esc(c);
  }
  return re;
}
export const globRe = (glob) => new RegExp(`^${body(glob)}$`);

export function classify(files, rules) {
  const compiled = rules.rules.map((r) => ({ ...r, re: globRe(r.pattern) }));
  let tier = 0; let userFacing = false, critical = false; const per = []; const areas = new Set();
  for (const raw of files) {
    const f = raw.replace(/\\/g, '/');
    const hits = compiled.filter((r) => r.re.test(f));
    const t = hits.length ? Math.max(...hits.map((h) => h.tier)) : rules.unknownTier;
    for (const h of hits) { if (h.area) areas.add(h.area); if (h.userFacing) userFacing = true; if (h.critical) critical = true; }
    if (!hits.length) critical = true;
    per.push({ file: f, tier: t, unknown: !hits.length }); tier = Math.max(tier, t);
  }
  return { tier, per, areas: [...areas], userFacing, critical };
}

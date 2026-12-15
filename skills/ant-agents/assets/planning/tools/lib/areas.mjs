// Areas: the product split into deployables (apps, services, libs) plus three shared areas (contracts, integration,
// platform). Data lives in config/areas.json; this engine is project-neutral. A file belongs to the FIRST area whose
// paths match it (deployables are listed before the shared areas); a file matching none is "unassigned".
// Deployables talk to each other only through contracts: `provides` / `consumes` hold contract names
// (contracts/<name>/v<N>/). Each area is checked by the gate command of config/team.json with {dir} = its checkDir;
// an area without one (platform) runs the full gate.
import { globRe } from './tiers.mjs';

export const DEPLOYABLE = ['app', 'service', 'lib'];
export const SHARED = ['contracts', 'integration', 'platform'];
const KIND_DIR = { app: 'apps', service: 'services', lib: 'libs' };

export const defaultDir = (name, kind) => `${KIND_DIR[kind]}/${name}`;
export const validName = (n) => /^[a-z][a-z0-9-]{0,39}$/.test(n);

export function load(doc) {
  const list = (doc?.areas || []).map((a) => {
    const dir = a.dir ?? (DEPLOYABLE.includes(a.kind) ? defaultDir(a.name, a.kind) : '');
    const paths = a.paths?.length ? a.paths : dir ? [`${dir}/**`] : [];
    return { ...a, dir, paths, re: paths.map(globRe), checkDir: a.checkDir ?? dir,
      provides: a.provides || [], consumes: a.consumes || [], maxParallel: a.maxParallel ?? 2, model: a.model || '' };
  });
  return list;
}

// Hand-off queue depth (D-086 item 1): how many tasks of an area may sit between hand-off and landing at once.
// `maxHandoffQueue` in config/areas.json is honoured only for deployables (app|service|lib) whose maxParallel is not 1,
// capped at MAX_HANDOFF_QUEUE (more = a new design). Every other area, an unknown area, or a value that is not an
// integer ≥1 → 1 (today's rule).
export const MAX_HANDOFF_QUEUE = 3;
export function handoffDepth(a) {
  if (!a || !DEPLOYABLE.includes(a.kind) || (a.maxParallel ?? 2) === 1) return 1;
  const v = a.maxHandoffQueue;
  return Number.isInteger(v) && v >= 1 ? Math.min(v, MAX_HANDOFF_QUEUE) : 1;
}

export function areaOf(file, areas) {
  const f = String(file).replace(/\\/g, '/');
  return areas.find((a) => a.re.some((r) => r.test(f)))?.name ?? null;
}

/** Files of a change that leave the task's area. Tasks without an area are not checked. */
// extra: exact file paths the coordinator allowed for this one task (task field "paths"); no globs, no folders.
export function boundary(files, taskArea, areas, extra = []) {
  if (!taskArea || !areas.length) return { outside: [], unassigned: [] };
  const allowed = new Set(extraPaths(extra)); const outside = []; const unassigned = [];
  for (const f of files) {
    if (allowed.has(String(f).replace(/\\/g, '/'))) continue;
    const a = areaOf(f, areas); if (!a) unassigned.push(f); else if (a !== taskArea) outside.push({ file: f, area: a });
  }
  return { outside, unassigned };
}

/** A task's extra paths: "a,b" or a list → normalised exact paths. */
export function extraPaths(v) {
  return (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim().replace(/\\/g, '/')).filter(Boolean);
}
/** Why an extra path is not an exact repo-relative file path, or null. */
export function badExtraPath(p) {
  if (/[*?[\]{}]/.test(p)) return `${p}: exact file paths only (no globs)`;
  if (p.startsWith('/') || /^[a-z]:/i.test(p) || p.split('/').includes('..') || p.split('/').includes('.')) return `${p}: repo-relative path without . or ..`;
  if (p.endsWith('/')) return `${p}: a file, not a folder`;
  return null;
}

/** Contracts a change touches (contracts/<name>/...) and who provides / consumes each. */
export function contractImpact(files, areas) {
  const names = [...new Set(files.map((f) => /^contracts\/([^/]+)\//.exec(String(f).replace(/\\/g, '/'))?.[1]).filter(Boolean))];
  return names.map((c) => ({ contract: c, providers: areas.filter((a) => a.provides.includes(c)).map((a) => a.name),
    consumers: areas.filter((a) => a.consumes.includes(c)).map((a) => a.name) }));
}

/** Config problems: duplicate names, bad kinds, consumed contracts nobody provides. */
export function problems(areas) {
  const out = []; const seen = new Set();
  for (const a of areas) {
    if (seen.has(a.name)) out.push(`area "${a.name}" listed twice`); seen.add(a.name);
    if (![...DEPLOYABLE, ...SHARED].includes(a.kind)) out.push(`area "${a.name}": kind "${a.kind}" (use ${[...DEPLOYABLE, ...SHARED].join(', ')})`);
    if (!a.paths.length) out.push(`area "${a.name}" has no paths`);
  }
  const provided = new Set(areas.flatMap((a) => a.provides));
  for (const a of areas) for (const c of a.consumes) if (!provided.has(c)) out.push(`area "${a.name}" consumes contract "${c}" that no area provides`);
  return out;
}

export const sharedAreas = () => [
  { name: 'contracts', kind: 'contracts', paths: ['contracts/**', 'tests/contract/**'], checkDir: 'tests/contract', maxParallel: 1 },
  { name: 'integration', kind: 'integration', paths: ['tests/e2e/**'], checkDir: 'tests/e2e' },
  { name: 'platform', kind: 'platform', paths: ['infra/**', 'scripts/**', '.githooks/**', '.github/**', 'docs/**', '{apps,services,libs,tests}/*', '*'], checkDir: '', maxParallel: 1 },
];

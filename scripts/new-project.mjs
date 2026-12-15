#!/usr/bin/env node
// Create a new agent-team project from this skill's template.
//   node new-project.mjs <project-folder> [init flags...]      (flags: see assets/planning/tools/init.mjs)
// Copies assets/planning -> <project-folder>/planning, then runs its tools/init.mjs (which asks the owner anything
// not given as a flag, or takes defaults with --yes). Zero dependencies.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '..', 'assets', 'planning');
const die = (m) => { console.error(`new-project: ${m}`); process.exit(1); };

const [target, ...flags] = process.argv.slice(2);
if (!target || target.startsWith('--')) die('usage: new-project.mjs <project-folder> [--profile lean|standard|full] [--stack node|python|rust|go|generic] [--areas web:app,api:service] [--yes] [init flags]');
if (!fs.existsSync(SRC)) die(`template not found at ${SRC}`);
const root = path.resolve(target.replace(/^~(?=\/|$)/, process.env.HOME || '~'));
const planning = path.join(root, 'planning');
if (fs.existsSync(planning) && fs.readdirSync(planning).length) die(`${planning} already exists and is not empty: this project is already set up.`);
if (fs.existsSync(path.join(root, 'product', 'product.git'))) die(`${root}/product/product.git exists: already initialised.`);

fs.cpSync(SRC, planning, { recursive: true, filter: (s) => !/(^|[\\/])(\.git|node_modules)([\\/]|$)/.test(s) });
if (!flags.includes('--name')) flags.push('--name', path.basename(root).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '') || 'project');
console.log(`Template copied to ${planning}\n`);
const r = spawnSync(process.execPath, ['tools/init.mjs', ...flags], { cwd: planning, stdio: 'inherit' });
process.exit(r.status ?? 1);

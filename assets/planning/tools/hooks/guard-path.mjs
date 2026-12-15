#!/usr/bin/env node
// PreToolUse hook for Write/Edit/NotebookEdit. Exit 2 = block (stderr goes back to the agent).
// The scratch-root allow-list of the Bash guard on the tool's file path (D-074 R1; rule in lib/scratch.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as scratch from '../lib/scratch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function check(filePath, root = ROOT) {
  return filePath ? scratch.checkPath(filePath, scratch.rule(root)) : null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let input = ''; try { input = fs.readFileSync(0, 'utf8'); } catch {}
  let file = ''; try { const t = JSON.parse(input).tool_input || {}; file = t.file_path || t.notebook_path || ''; } catch { process.exit(0); }
  const why = check(file);
  if (why) { console.error(`guard: blocked. ${why}`); process.exit(2); }
}

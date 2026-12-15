// Runs one command for the team tool and ends it with the tool (T-071). A tool killed mid-run (SIGKILL, a shell
// timeout) frees its heavy-run slot at the next poll, but its command (cargo and the compilers it started) went on
// running outside any slot. Here the command runs in its own process group; when the tool that started us is gone
// (we were re-parented), when we are signalled, and when the command ends, the whole group is ended.
// Usage (from team.mjs only): node run-guard.mjs <tool pid>, command in TEAM_RUN_CMD. Exit status = the command's.
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';

const parent = Number(process.argv[2]);
const cmd = process.env.TEAM_RUN_CMD;
if (!cmd || !Number.isInteger(parent) || parent <= 0) { console.error('run-guard: node run-guard.mjs <tool pid> with TEAM_RUN_CMD'); process.exit(2); }
const env = { ...process.env }; delete env.TEAM_RUN_CMD;
const WIN = process.platform === 'win32';

// detached: own process group (POSIX), so one signal reaches every process the command started
const child = spawn(cmd, { shell: true, stdio: 'inherit', env, detached: !WIN });
function endGroup(sig) {
  if (!child.pid) return;
  if (WIN) { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); return; }
  try { process.kill(-child.pid, sig); } catch {} // ESRCH: the group has ended
}
let ending = false;
function stop(sig) {
  if (ending) return; ending = true;
  endGroup(sig); setTimeout(() => endGroup('SIGKILL'), 5000).unref();
}
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => stop(s));
// the tool is gone when we no longer are its child (process.ppid is read live)
const watch = setInterval(() => { if (process.ppid !== parent) stop('SIGTERM'); }, 300);

child.on('error', (e) => { console.error(`run-guard: ${e.message}`); process.exit(127); });
child.on('exit', (code, sig) => {
  clearInterval(watch);
  if (!WIN) endGroup('SIGKILL'); // what the command left running in its group ends with it
  process.exit(code ?? 128 + (os.constants.signals[sig] || 1));
});

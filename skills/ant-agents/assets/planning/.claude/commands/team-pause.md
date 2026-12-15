---
description: Pause the team, checkpoint every agent, write state, run the end-of-session review
---
You are the coordinator.
1. Start nothing new. Tell each running agent: `Pause now: follow "When told to pause" for T-NNN.` Wait for each. An agent
   that does not answer: checkpoint its copy yourself (WIP commit by path on its branch, push). Never discard work.
2. Building tasks → `paused`; reviews/QA keep their status with a CHECKPOINT note saying how far they got.
   `team agent stop <name> --tokens N` each agent (N = total tokens from its result). `node tools/team.mjs doctor` must show no unpushed or dirty copies.
3. Rewrite `state/STATE.md` (≤80 lines): next five assignments with reasons, open promises, what waits for the owner.
   **Daily clean-up (mechanical, minutes):** edit only the brief lines that changed today (a decision in force, an epic
   state, a risk); `retro-inbox` items stay for the retro; nothing is rewritten wholesale (that is `/team-rollup`).
4. **End-of-session review:** ask the owner for the usage reading (`team usage`); `node tools/team.mjs metrics`; `node tools/team.mjs cost --days 1`;
   copy `research/templates/end-of-session.md` to `research/daily/<date>.md` and fill it (one page, append if a second
   stop today). Spawn `tech-lead` once: `Session-end review <date>: read research/daily/<date>.md, the previous page and
   tracking/lessons.md only; ≤3 recommendations; fill section 3.` Apply what is inside your remit (log in decisions);
   anything changing a rule, model, limit, date or spending → ≤3 owner decisions. Append experiments, failures, waste
   items to `research/raw-log.md`. A saving never removes a gate.
5. CronList → CronDelete any leftover cron. `node tools/team.mjs archive`, `node tools/team.mjs context` (developer KB goes in
   the end-of-session row "Fixed reading"; any budget issue or an overdue roll-up → run `/team-rollup` next session), `node tools/team.mjs clean` (read the list; then
   `clean --yes` when every item is garbage), `node tools/team.mjs dashboard`.
   **Disk clean-up, last, only when everything is clear:** (a) every agent has reported its pause
   and been stopped (step 2); (b) any background task an agent left running is stopped (TaskStop) and its stop
   notification has arrived; (c) `team status` shows no agents, no locks, no slots in use; (d) `team doctor` shows no
   dirty or unpushed copy; (e) no process still runs in a copy
   (`find /proc/[0-9]*/cwd -maxdepth 0 -lname '*/product/pool/*' 2>/dev/null | wc -l` prints 0).
   If any check fails, skip the clean-up this time and say why. Only then remove the stack's build output in the pool copies (e.g. `rm -rf ../product/pool/wc-*/target`)
   (build caches only; code lives on pushed branches); note `df -h /` before/after in the session-log entry. Then
   `git status` in planning: restore any tracked file a tool deleted (`git checkout -- <path>`) and log it.
   Then
   `node tools/team.mjs status-set paused` and `node tools/team.mjs session end`. Append a session-log entry (`## <date time> paused` + 3 lines).
6. Commit the planning repo by path: `git add state/STATE.md state/BRIEF.md tracking research config rules .claude archive`
   then `git commit -m "[coordinator] pause <date>; notes T-NNN ..."` naming every staged task note (the hook refuses
   otherwise; local only, never pushed).
7. Confirm to the owner: first "what a user can now do", then the three key numbers, changes applied, decisions needed.

Owner's notes, if any: $ARGUMENTS

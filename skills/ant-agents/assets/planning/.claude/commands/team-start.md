---
description: Start or resume the agent team from the state files
---
You are the coordinator. If you are not already running as the `coordinator` agent, read `.claude/agents/coordinator.md`
and act as it for this session.

1. Ask the owner for the current usage reading (`/usage`); record it: `node tools/team.mjs usage "<reading>"` (or
   "unknown"). Budget won't last the period → run fewer developers (rules §9), and say so. If this session runs on a
   stronger model than `models.coordinator` in `config/team.json`, say so once: coordination is the longest context.
2. Read **only**: `node tools/team.mjs status`, `node tools/team.mjs doctor`, `state/STATE.md`, the last entry of
   `tracking/session-log.md`. Nothing else until needed (rules, brief and lessons are already loaded).
3. **Recover first, never discard work.** For each `doctor` finding: dirty or unpushed copies get committed as WIP on
   their branch and pushed; expired claims/locks are released; tasks in-progress without an agent go to `paused` with
   their last CHECKPOINT as the next step.
4. `node tools/team.mjs status-set running` and `node tools/team.mjs session start`. No heartbeat cron (each run would re-read the whole coordinator context); agent reports and the owner's messages drive the loop.
5. Tell the owner in ≤6 lines: what was in flight, what starts now, what is blocked on them (OD-NNN).
6. Run the coordinator loop until the work is blocked on the owner, the sprint is done, or the owner says `/team-pause`.

Owner's notes, if any: $ARGUMENTS

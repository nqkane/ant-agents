# Card: coordinator operations (pool copies, runs, sweeps). Grows from your own lessons; keep each line one rule.

- Never clean up or release a working copy while its agent may run: check `team status` agents, ask the holder.
  After a stop, re-claim or adopt the copy before the agent resumes.
- A hand-back is not the end of a run: an agent "waiting on its own background work" can wake and keep working.
  Start the same agent name again only after its "finished" notification.
- A sweep row's coordinator `paths=` comes from the branch diff, not a content grep.
- Before starting a row, read its design's Tests-first / test-writer line: a second-agent writer means name a tester first, even at tier 1.
- After a team-size cut, rewire every open row naming a retired agent before starting runs; `team next` may still suggest them.
- Chain role-setting and agent start with `&&` and check each refusal before spawning.
- Create every task with `--files` (tier defaults to 2, raise-only). Spawn prompts never name a pool copy: the agent claims its own.
- Before starting a build, check its area's hand-off queue holder and whether it needs another unlanded row's API: `team next` does not see either.

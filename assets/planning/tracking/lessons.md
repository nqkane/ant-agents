# Lessons (every agent reads this at run start; keep ≤40 lines; retire lessons that became rules)

Imported from a previous project; still to be confirmed here:
- `npx <pkg>`, bare `npx tool` and `npm exec -- node` each downloaded and ran a registry package. Use `node <script>`,
  `npm run <script>`, or `--no-install`. (Now blocked by the guard hook, which also blocks mere mentions in shell
  commands: write prose with the Write tool.)
- Common review rejections: code departs from a design with no record; client values disagree with the database
  (derive from one source + drift test); guessed facts where a sourced one is needed; stale base or committed conflict
  markers; deny-list guards (prefer allow-lists, test hostile variants); tests that cannot fail; fakes that do not
  mirror the real rules; server-only data reaching the client.
- Several agents running browser e2e at once caused timeouts: heavy runs go through slots (max 2).
- Never clean up a working copy while its agent may run; commit and push at least hourly.
- Live tracking files grew far past their intended size within days: budgets + archive at every pause.
- Hand counts and script counts of the same metric disagreed: one counting method per metric, in code.

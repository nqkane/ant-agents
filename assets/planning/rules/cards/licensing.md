# Card: licences, dependencies, contributors

- The project's licence and the allowed-licence list for dependencies are an owner decision (record it in `rules/project.md`
  and `tracking/owner-decisions.md`). Changing either is the owner's call.
- Never copy code from a project whose licence does not allow it, not even snippets.
- New dependency (one at a time, single-owner area `deps`): the security gate writes SEC-NNN (maintainer, age, downloads,
  install scripts, transitive count, advisories, licence, typosquat) before anyone installs it; the install command
  carries `# cleared:SEC-NNN`.
- A licence outside the allow list: owner decision (OD-NNN) first.
- Outside contributors, a public repo, a CLA: tell the owner at once.

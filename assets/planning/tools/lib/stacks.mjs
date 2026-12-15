// Stack presets for `init --stack <name>` (and the owner's OD-002 answer): what a stack adds to an otherwise
// stack-neutral template. Data only; init applies it. Add a stack = add an entry here (and a line in README "Stacks").
//   allow     Claude Code permission rules added to .claude/settings.json (the coordinator session; agents inherit the pattern)
//   tiers     rules appended to config/tiers.json (manifests and lockfiles are tier 2, area "deps": one dependency change at a time)
//   ignore    lines appended to the product .gitignore
//   areaCheck the body of every new area's check.sh (hand-off and landing run it); {{AREA}} is filled in
//   config    keys merged into config/team.json
const when = (file, cmd, none) => `if [ -f ${file} ]; then ${cmd}; else echo "{{AREA}}: ${none}"; fi`;
const deps = (...patterns) => patterns.map((pattern) => ({ pattern, tier: 2, area: 'deps' }));

export const STACKS = {
  generic: {
    label: 'no stack assumptions (fill {dir}/check.sh yourself)',
    allow: [], tiers: [], ignore: [],
    areaCheck: 'echo "{{AREA}}: no checks yet (add them when the stack is chosen, OD-002)"',
    config: {},
  },
  node: {
    label: 'Node / TypeScript (npm)',
    allow: ['Bash(npm test:*)', 'Bash(npm run test:*)', 'Bash(npm run lint:*)', 'Bash(npm run build:*)', 'Bash(npm run typecheck:*)', 'Bash(node --test:*)'],
    tiers: deps('**/{package.json,package-lock.json,pnpm-lock.yaml,yarn.lock,tsconfig.json}'),
    ignore: ['node_modules/', 'dist/', 'coverage/'],
    areaCheck: when('package.json', 'npm test --silent', 'no package.json yet'),
    config: {},
  },
  python: {
    label: 'Python (pytest, ruff)',
    allow: ['Bash(pytest:*)', 'Bash(python3 -m pytest:*)', 'Bash(ruff check:*)', 'Bash(ruff format:*)', 'Bash(mypy:*)'],
    tiers: deps('**/{pyproject.toml,requirements*.txt,uv.lock,poetry.lock,setup.cfg}'),
    ignore: ['__pycache__/', '.venv/', '.pytest_cache/', '.ruff_cache/', '*.egg-info/'],
    areaCheck: when('pyproject.toml', 'python3 -m pytest -q', 'no pyproject.toml yet'),
    config: {},
  },
  go: {
    label: 'Go',
    allow: ['Bash(go build:*)', 'Bash(go test:*)', 'Bash(go vet:*)', 'Bash(gofmt:*)'],
    tiers: deps('**/{go.mod,go.sum}'),
    ignore: ['bin/'],
    areaCheck: when('go.mod', 'go vet ./... && go test ./...', 'no go.mod yet'),
    config: {},
  },
  rust: {
    label: 'Rust (cargo; caps compile jobs per run, never shares build output between clones)',
    allow: ['Bash(cargo build:*)', 'Bash(cargo test:*)', 'Bash(cargo clippy:*)', 'Bash(cargo fmt:*)', 'Bash(cargo deny:*)', 'Bash(cargo tree:*)', 'Bash(cargo metadata:*)', 'Bash(cargo doc:*)'],
    tiers: deps('**/{Cargo.toml,Cargo.lock,deny.toml,rust-toolchain.toml}'),
    ignore: ['target/'],
    areaCheck: when('Cargo.toml', 'cargo fmt --check && cargo clippy -q -- -D warnings && cargo test -q', 'no Cargo.toml yet'),
    config: { cargo: { jobs: 3, configRoots: [] } },
  },
};

export const PROFILES = {
  lean: { developers: 2, heavySlots: 1, note: 'solo owner, small product: two developers so every task has a different reviewer' },
  standard: { developers: 3, heavySlots: 2, note: 'the tested default' },
  full: { developers: 5, heavySlots: 3, note: 'needs a strong machine and a large usage allowance (see README: scaling)' },
};

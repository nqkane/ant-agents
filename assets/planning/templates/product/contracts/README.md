# contracts
Versioned interfaces between areas: `contracts/<name>/v<N>/` (schemas, events, messages). Breaking change =
new version; the old one stays until every consumer has moved (`team areas --contract <name>` lists them).
Contract test cases live in `tests/contract/<name>/v<N>/` and run against the provider and every consumer's fake.

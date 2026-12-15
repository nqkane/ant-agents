# Card: contract designs (tech lead designs, contract tasks)

- A contract change that adds a type or key: grep the contract's test vectors for rows the change makes false and rule each (rewrite/drop) in the design.
- A design that adds vector rows: grep the provider's and consumers' contract tests for count pins and rule each; a non-vacuity count is a floor (>=), exact only where the number is the contract.
- The design's provider line names the public expression the consumer will write (function / constructor + return type), not a type name. "On main" = it compiles or runs from the consumer's area.
- Breaking change = new version `contracts/<name>/v<N+1>/`; the old one stays until `team areas --contract <name>` shows no consumer.

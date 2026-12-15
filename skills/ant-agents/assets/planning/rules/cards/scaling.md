# Card: growing past one machine (moved from rules/shared.md §9, 2026-12-05)

Already true: code moves only through the remote; per-agent clones; shared state behind `tools/lib/store.mjs`
(leases from the store's clock + fencing tokens); single writer of planning files; one landing command; worker registry
`config/workers.json`. Scale triggers, in order: budget won't last → cut usage per landing, don't add agents · fewer
ready streams than agents → don't add · slot wait >10 min or >2 retries/day → hosted gate, then a second machine ·
landing queue > gate time → merge queue · daily idle on a lock → split areas · an incident outside a folder → containers.
Before a second machine: move the store behind a service (same semantics, one contract test suite, switch once),
per-agent short-lived credentials as files, only the lander may push main, one pinned image.

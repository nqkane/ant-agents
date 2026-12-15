# Card: versions, releases, publishing

- A release needs a QA release report (`tracking/reviews/RELEASE-<date>.md`) with no open blocker or major defect
  **and** the owner's explicit go (rules §3). Installers, signing certificates, stores and accounts are owner-only.
- Release gates between versions (preview → beta → 1.0) are owner decisions; the north star lists them.
- Run the full end-to-end suite and the nightly gate on a fresh clone before the report; red nightly = no report.

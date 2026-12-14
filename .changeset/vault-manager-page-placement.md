---
'@growi/vault-manager': major
---

vault-manager now decides where each page's file belongs. It keeps a list of every page's placements (namespace and file path), reads the page from GROWI's database when it applies an instruction, and writes the file only where the page's current grant allows, removing it from everywhere else. A grant change, delete or rename that overlaps another operation can no longer leave a file in a namespace its readers lost access to, and a reconcile or rebuild now removes stray files as well as adding missing ones.

Breaking changes:

- Use it with GROWI v8.1 or later. The instructions apps/app writes are now `place-pages`, `reconcile` and `rebuild`; instructions of the previous ops (`upsert`, `bulk-upsert`, `remove`, `rename-prefix`, `reset-all`) are abandoned without being applied. Paired with GROWI v8.0, it refuses GROWI's internal requests with a 409 that says which versions to use.
- The Vault content needs a rebuild after the upgrade. Until an administrator rebuilds it from the GROWI admin page, clones are refused, and `/health` reports `formatState: "rebuild-required"`.
- The compose-view request takes the reader (`userId` and `groupIds`) instead of a namespace list, and `/health` adds `formatVersion`, `formatState` and `applyRetry`.

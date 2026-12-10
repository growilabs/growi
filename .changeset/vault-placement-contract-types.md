---
'@growi/core': minor
---

Add the placement-based vault instruction contract types (`place-pages`, `reconcile` and `rebuild` instructions, reconcile run state, placement format version, and the reader-based compose-view request) next to the existing ones. The previous `VaultInstructionOp` and `ComposeViewRequest` are renamed to `LegacyVaultInstructionOp` and `LegacyComposeViewRequest`; the original names now refer to the new contract.

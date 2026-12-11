---
'@growi/core': minor
---

Replace the vault instruction contract types with the placement-based contract: `place-pages`, `reconcile` and `rebuild` instructions (`VaultInstruction`, `VaultInstructionOp`, `VaultReconcileScope`), the reconcile run state, the placement format version, and the reader-based compose-view request (`ComposeViewRequest` with `VaultReader`). The previous instruction ops and their payload and document types (`upsert`, `bulk-upsert`, `remove`, `rename-prefix`, `reset-all`; `VaultInstructionPayload`, `VaultBulkUpsertEntry`, `VaultInstructionDoc`) and the namespace-list compose-view request are removed.

Also add the `VaultApplyRetry` shape and the `VaultManagerHealth` response of vault-manager's `/health`, so that vault-manager and apps/app share one definition.

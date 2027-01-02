---
'@growi/core': minor
---

Replace the vault instruction contract types with the placement-based contract: `place-pages`, `reconcile` and `rebuild` instructions (`VaultInstruction`, `VaultInstructionOp`, `VaultReconcileScope`), the reconcile run state, the placement format version, and the reader-based compose-view request (`ComposeViewRequest` with `VaultReader`). The previous instruction ops and their payload and document types (`upsert`, `bulk-upsert`, `remove`, `rename-prefix`, `reset-all`; `VaultInstructionPayload`, `VaultBulkUpsertEntry`, `VaultInstructionDoc`) and the namespace-list compose-view request are removed.

Also add the `VaultApplyRetry` shape and the `VaultManagerHealth` response of vault-manager's `/health`, so that vault-manager and apps/app share one definition.

Also export the constants `VAULT_RECONCILE_SCOPE_KINDS`, `VAULT_RECONCILE_FAILURE_KINDS` and `VAULT_RECONCILE_RUN_STATUSES`, so that the schemas in vault-manager and apps/app list the same enum values.

Also export `VAULT_CLIENT_FORMAT_HEADER`, the header in which apps/app sends its placement format version on every authenticated request to vault-manager.

---
'@growi/core': minor
---

Removed the `grant-change-prefix` vault instruction op and the `fromNamespace` payload field from the shared vault instruction types. A bulk grant change is expressed as per-page remove and upsert instructions.

Added `abandonedAt: Date | null` to `VaultInstructionDoc`. vault-manager sets it when it gives up on an instruction; apps/app only ever writes `null`.

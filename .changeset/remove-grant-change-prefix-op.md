---
'@growi/core': minor
---

Removed the `grant-change-prefix` vault instruction op and the `fromNamespace` payload field from the shared vault instruction types. A bulk grant change is expressed as per-page remove and upsert instructions.

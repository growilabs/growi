---
'@growi/vault-manager': minor
---

vault-manager no longer runs out of memory or slows to minutes per instruction while it applies a large bootstrap. Trees are read through a long-lived `git cat-file --batch` process instead of loading whole pack files into memory, each bulk-upsert writes every changed directory once and one at a time, and revision bodies are streamed. The V8 heap is now limited to 25% of the container's memory limit unless `V8_MAX_HEAP_SIZE` (MB) is set; give the container 512Mi or more.

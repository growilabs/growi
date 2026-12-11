@AGENTS.md

# apps/app Specific Knowledge

When working on page save, update, or revision operations, read the
**page-save-origin-semantics** skill (`.claude/skills/learned/page-save-origin-semantics/`)
first. Do not assume `revisionId` is always sent: Yjs collaborative editing saves without
it, and conflict detection must stay separate from other revision-based features (diff,
history).

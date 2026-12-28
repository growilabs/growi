# Model Selection

Which model tier to use when dispatching a subagent. Tiers are named without a version
id so this survives model releases.

- **Haiku** — lookups and searches whose result you only need summarized; small,
  frequent worker invocations.
- **Sonnet** — straightforward, well-specified implementation where the shape is
  already decided.
- **Opus** — architectural decisions, tricky debugging, subtle correctness, review,
  and orchestrating other agents.

`/kiro-impl` applies these tiers per task; see `kiro-impl-orchestration.md`. Every
review goes to the `reviewer` agent, which sets its own model and effort (`review.md`).

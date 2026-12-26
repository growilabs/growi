# Security

- **Secrets**: Never write API keys, passwords, or tokens into code, tests, or docs; read
  them from environment variables or the app's config. If you find one already
  committed, tell the user so it can be rotated.
- **Security-sensitive changes**: When a change touches authentication, authorization,
  what data a response or error message exposes, or passes request-derived values into
  a database query (including `$regex`), a file path, an outbound URL, or HTML output,
  run a security review of it (in Claude Code: `/security-review`) before calling the
  work done. Who runs it, and what the skill does not see, is in `review.md`.

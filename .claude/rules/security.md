# Security

- **Secrets**: Never write API keys, passwords, or tokens into code, tests, or docs; read
  them from environment variables or the app's config. If you find one already
  committed, tell the user so it can be rotated.
- **Security-sensitive changes**: When a change touches authentication, authorization, or
  what data a response exposes, run a security review of it (in Claude Code:
  `/security-review`) before calling the work done.

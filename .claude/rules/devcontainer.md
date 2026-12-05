# Devcontainer Environment

## Service Connectivity

This project runs inside a devcontainer defined in `.devcontainer/compose.yml`. The Docker Compose services are **always accessible by hostname** — do NOT run connectivity checks (`ping`, `nc`, `node net.connect`, etc.) before using them.

| Service | Hostname | Port | Notes |
|---------|----------|------|-------|
| MongoDB | `mongo` | `27017` | Replica set `rs0`; required for transactions and change streams |
| Elasticsearch | `elasticsearch` | `9200` | Full-text search |

## MongoDB

Connection string (already in `apps/app/.env.development`):
```
mongodb://mongo:27017/growi?replicaSet=rs0
```

`mongosh` is **not** installed in the devcontainer (`app` service). To run ad-hoc queries, use the MongoDB driver that `apps/app` depends on, running Node from `apps/app` so `require('mongodb')` resolves:

```bash
cd apps/app && node -e "
const { MongoClient } = require('mongodb');
async function main() {
  const client = new MongoClient('mongodb://mongo:27017/growi?replicaSet=rs0');
  await client.connect();
  const db = client.db('growi');
  // ... your query here ...
  await client.close();
}
main().catch(console.error);
"
```

## Smoke Testing the App

The development server **can always be started** in the devcontainer for smoke and integration verification. Never claim the runtime environment is unavailable.

See `apps/app/.claude/skills/app-commands/SKILL.md` → **Smoke Testing** section for the full workflow.

## Git Worktrees Get Their Own Dependencies

In a worktree, including the ones Claude Code creates under `.claude/worktrees/`, run
`turbo run bootstrap` before you build, test, or lint, the same command the devcontainer
runs on creation. pnpm links packages from the shared store, so it takes seconds. (It
runs `pnpm install`: the next section applies.)

Do not make a worktree's `node_modules` a symlink to the main checkout's, by hand or with
Claude Code's `worktree.symlinkDirectories` setting. Any pnpm command in such a worktree
then rewrites the main checkout's `node_modules` through the link, and the main dev
server and the other worktrees lose their packages. That includes `pnpm run ...`,
`pnpm vitest`, and the integration tests' setup, which runs `pnpm run dev:migrate:up`
when `MONGO_URI` is set. If `ls -ld node_modules apps/app/node_modules` shows a symlink,
remove the link (`rm node_modules` removes only the link) and install. If the main
checkout was already rewritten, run `turbo run bootstrap` there too.

A worktree under `.claude/worktrees/` with no `node_modules` still resolves some
packages, because Node walks up to the main checkout's `node_modules`. A command that
passes there proves nothing about the worktree's own lockfile; install first.

## Do Not Run pnpm Commands Concurrently

Never run `pnpm install` in parallel with any `turbo run` / `pnpm run` /
`pnpm vitest` invocation — even in a different worktree. pnpm's
dependency-status check (`runDepsStatusCheck`) spawns an internal
`pnpm install`; two installs contend on the shared store lock and both fail
with `Command was killed with SIGINT`. When orchestrating parallel subagents,
serialize installs against any agent's build/test runs.

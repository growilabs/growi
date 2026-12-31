# Project Structure

## Monorepo Layout

```
growi/
├── apps/
│   ├── app/           # Main GROWI application (Next.js + Express + MongoDB)
│   ├── attachment-text-extractor/ # Attachment text extraction microservice (Hono)
│   ├── growi-vault-manager/ # GROWI Vault engine: writes per-ACL git repositories (Ts.ED + isomorphic-git + MongoDB)
│   ├── pdf-converter/ # PDF conversion microservice (Ts.ED + Puppeteer)
│   └── slackbot-proxy/# Slack integration proxy (Ts.ED + TypeORM + MySQL)
├── packages/          # Shared libraries
│   ├── core/          # Domain types & utilities hub (see below)
│   ├── ui/            # React component library
│   ├── editor/        # Markdown editor
│   └── pluginkit/     # Plugin framework
└── .claude/
    ├── rules/         # Always loaded into every session
    └── skills/        # Load on demand via Skill tool
```

## @growi/core — Shared Domain Hub

`@growi/core` is the single source of truth for cross-package types and utilities, depended on by all other packages (10+ consumers).

- **Shared interfaces go here** — `IPage`, `IUser`, `IRevision`, `Ref<T>`, `HasObjectId`, etc.
- **Cross-cutting pure utilities** — page path validation, ObjectId checks, `serializeUserSecurely()`
- **Global type augmentations** — `declare global` in `index.ts` propagates to all consumers
- Minimal runtime deps (only `bson-objectid`); safe to import from both server and client

> When adding a new interface used by multiple packages, put it in `@growi/core`, not in the consuming package.

## Build Order Management

Turborepo build dependencies are declared **explicitly**, not auto-detected from `pnpm-workspace.yaml`.

When a package gains a new workspace dependency on another buildable package (one that produces `dist/`), declare it in a per-package `turbo.json`:

```json
// packages/my-package/turbo.json
{
  "extends": ["//"],
  "tasks": {
    "build": { "dependsOn": ["@growi/some-dep#build"] },
    "dev":   { "dependsOn": ["@growi/some-dep#dev"] }
  }
}
```

- `"extends": ["//"]` inherits root task definitions; only add the extra `dependsOn`
- Omitting this causes Turborepo to build in the wrong order → missing `dist/` → type errors

## Adding Workspace Dependencies

When referencing another package in the monorepo, use the `workspace:` protocol — never a hardcoded version:

```json
{ "@growi/core": "workspace:^" }
```

After editing `package.json`, run `pnpm install` from the repo root to update the lockfile.

## Duplicate Versions

`ci-app-lint` runs `pnpm dedupe --check` and fails when `pnpm-lock.yaml` holds two versions
of a package where one would satisfy every range. To fix it, run
`pnpm dedupe --config.minimumReleaseAge=0` at the repo root and commit the lockfile. New npm
releases alone do not make the check fail. Keep the option, as CI does: pnpm otherwise avoids
versions published in the last 24 hours and moves such a version in the lockfile back to an
older one.

CodeMirror, Lezer and Yjs packages must have exactly one version, also when the ranges do not
overlap (`pnpm dedupe` leaves both versions then). `bin/lockfile/check-single-version.ts`
checks that in the same job and prints which dependent holds the other version. When you
raise `@codemirror/view` or `@codemirror/state` in one `package.json`, raise both packages
in every `package.json` that declares them.

Ordinary updates create such duplicates in packages they do not mention. Two copies break
CodeMirror / Lezer at runtime (see the `editor-dependency-debugging` skill) and
`.next/node_modules` symlinks in production (see
`apps/app/.claude/rules/package-dependencies.md`).

Do not add an `overrides:` entry in `pnpm-workspace.yaml` just to remove a duplicate. Use one
only when `pnpm dedupe` cannot reach the version you need (the ranges do not overlap), scope
it as `parent>child`, and write in its comment what breaks without it and when it can be
removed.

## New Package Defaults

When creating a new package, use **Biome + Vitest** from the start (not ESLint/Prettier/Jest):

```bash
biome check <files>          # lint + format check
biome check --write <files>  # auto-fix
```

Configuration lives in the root `biome.json` (inherited by all packages). Legacy packages may still use ESLint during migration — don't add ESLint to new packages.

## Changeset Workflow

```bash
# 1. After making changes that affect published packages:
npx changeset          # Describe the change, select bump type

# 2. Commit both code and the generated .changeset/*.md file

# 3. On release:
pnpm run version-subpackages   # Updates CHANGELOG.md + package.json versions
pnpm run release-subpackages   # Publishes @growi/core, @growi/pluginkit to npm
```

Published packages: `@growi/core`, `@growi/pluginkit`. Internal packages do not need changesets.

The "Release Subpackages" PR (`changeset-release/master`) changes `pnpm-lock.yaml` widely
by design (`version-subpackages` ends with `pnpm update "@growi/*" -r && pnpm dedupe`),
and no CI runs on it. To get those bumps tested, first merge a PR from an ordinary branch
that runs those same two commands and nothing else. `pnpm dedupe` alone does not
reproduce the bumps; they come from the `pnpm update` step.
The Release Subpackages PR is regenerated on every push to master and resolves its
dependencies again, so before merging it, check that its `pnpm-lock.yaml` diff is empty;
if it is not, run the two commands on an ordinary branch again.

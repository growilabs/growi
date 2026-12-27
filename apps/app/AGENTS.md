# GROWI Main Application (apps/app)

The main GROWI wiki application - a full-stack Next.js application with Express.js backend and MongoDB database.

## Technology Stack

| Layer | Technology |
|-------|------------|
| **Frontend** | Next.js 16 (Pages Router), React 18 |
| **Backend** | Express.js with custom server |
| **Database** | MongoDB — Mongoose models being migrated to Prisma (see the repository-root `.claude/rules/model.md`) |
| **State** | Jotai (UI state) + SWR (server state) |
| **API** | RESTful API v3 with OpenAPI specs |
| **Testing** | Vitest, React Testing Library |

## Quick Reference

### Essential Commands

```bash
# Development
pnpm run dev                    # Start dev server (or turbo run dev from root)
pnpm run dev:migrate            # Run database migrations

# Quality Checks
pnpm run lint:typecheck         # TypeScript type check
pnpm run lint:biome             # Biome linter
pnpm run test                   # Run tests

# Build
pnpm run build                  # Build for production

# Run Specific Tests
pnpm vitest run yjs.integ       # Use partial file name
pnpm vitest run helper.spec     # Vitest auto-finds matching files
```

### Key Directories

```
src/
├── pages/                 # Next.js Pages Router (*.page.tsx)
├── features/             # Feature modules (recommended for new code)
│   └── {feature-name}/
│       ├── server/       # Server-side (models, routes, services)
│       └── client/       # Client-side (components, hooks, states)
├── server/               # Express server (legacy structure)
│   ├── models/           # Mongoose models
│   ├── routes/apiv3/     # API v3 routes
│   └── service/          # Business logic
├── components/           # React components (legacy)
├── states/               # Jotai atoms
└── stores-universal/     # SWR hooks
```

## Development Guidelines

- **New features** go in `src/features/{feature-name}/`, split into `server/` and `client/`, with an `index.ts` barrel as the public surface.
- **State**: Jotai for UI state, SWR for server data.
- **Pages**: Next.js Pages Router files use the `.page.tsx` suffix; layouts use the `getLayout` pattern.
- **API routes**: `src/server/routes/apiv3/`, mounted at `/_api/v3`, documented with `@openapi` JSDoc.
- **Imports**: `~/` maps to `src/`. The full convention is in `.claude/rules/import-convention.md`.
- **CodeMirror**: use it through `@growi/editor` (`packages/editor`); add what you need there instead of importing CodeMirror packages (`@codemirror/*`, `@uiw/react-codemirror`, ...) here. Biome's `noRestrictedImports` enforces this. The one exception is the AI chat input (`features/mastra/.../PageMentionInput/`), which builds its own small editor around app-only pieces (`LinkedPagePath`, the router, the chat UI); other specs reach its editor through `PageMentionInput/find-editor-view.ts`. Keep the CodeMirror packages in this `package.json` anyway: `@growi/editor`'s build leaves them external, so apps/app resolves them at runtime (`.claude/rules/package-dependencies.md`).
  - Biome replaces the whole rule config per override, so in `biome.json` the CodeMirror pattern appears in both the `apps/app/**` override and the server/shared-code override, and the exception's override repeats the `paths` of the `apps/app/**` override. Change them together.

## Before Committing

```bash
pnpm run lint    # Type check, Biome, and the route-guard / import-convention / no-CJS / styles / OpenAPI / i18n checks that CI runs
pnpm run test
pnpm run build   # Optional: CI (ci-app-prod.yml) runs the production build on pull requests
```

## Key Features

| Feature | Directory | Description |
|---------|-----------|-------------|
| Page Tree | `features/page-tree/` | Hierarchical page navigation |
| AI chat | `features/mastra/` | In-app AI chat agent (Mastra, multiple providers) |
| Search | `features/search/` | Elasticsearch full-text search |
| Plugins | `features/growi-plugin/` | Plugin system |
| OpenTelemetry | `features/opentelemetry/` | Monitoring/telemetry |
| draw.io | `features/drawio/` | Diagram integration; related code also lives outside this directory (editor modal, viewer script, `packages/remark-drawio`) — the 関心マップ in [the spec](../../.kiro/specs/drawio/design.md) is the full map |

## Skills (On Demand)

When working in this directory, these skills are offered and loaded when a task matches them (see `.claude/skills/` for the full set):

- **app-architecture** - Directory structure, feature-based patterns
- **app-commands** - apps/app specific commands (migrations, OpenAPI, etc.)
- **app-specific-patterns** - Jotai/SWR/Next.js patterns, testing

## Rules

Every file in `apps/app/.claude/rules/` is loaded when working in this directory, in
addition to the repository-root `.claude/rules/`. Each rule file says what it covers.

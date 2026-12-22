# GROWI Slackbot Proxy (apps/slackbot-proxy)

A proxy service that enables Slack integration for GROWI instances, handling OAuth flows, event subscriptions, and message relay between Slack and GROWI.

## Technology Stack

| Component | Technology |
|-----------|------------|
| **Framework** | Ts.ED 6.x (Express-based TypeScript framework) |
| **Database** | MySQL with TypeORM 0.2.x |
| **Slack SDK** | @slack/oauth, @slack/web-api |
| **Views** | EJS templates |
| **Graceful shutdown** | @godaddy/terminus |

## Quick Reference

### Essential Commands

```bash
# Development
pnpm run dev                        # Start dev server with nodemon

# Quality Checks
pnpm run lint:typecheck             # TypeScript type check
pnpm run lint:biome                 # Biome linter
pnpm run lint:styles                # Stylelint for src/**/*.scss and *.css
pnpm run lint                       # Run all of the above
pnpm run test                       # Vitest

# Build & Production
pnpm run build                      # Build for production
pnpm run start:prod                 # Start production server
```

### Directory Structure

```
src/
├── index.ts                  # Application entry point
├── Server.ts                 # Ts.ED server configuration
├── entities/                 # TypeORM entities
│   ├── installation.ts       # Slack app installation data
│   ├── relation.ts           # GROWI-Slack relation mapping
│   ├── order.ts              # Pending GROWI registration
│   └── system-information.ts # System metadata
├── repositories/             # TypeORM repositories
├── controllers/              # Ts.ED controllers
│   ├── slack.ts              # Slack event handlers
│   ├── growi-to-slack.ts     # GROWI → Slack message relay
│   ├── top.ts                # Landing page
│   ├── term.ts               # Terms of service
│   └── privacy.ts            # Privacy policy
├── services/                 # Business logic
│   ├── InstallerService.ts   # Slack app installation
│   ├── RegisterService.ts    # GROWI registration
│   ├── RelationsService.ts   # GROWI-Slack relations
│   └── growi-uri-injector/   # URI injection for Slack messages
├── middlewares/              # Express middlewares
│   ├── slack-to-growi/       # Slack → GROWI direction
│   └── growi-to-slack/       # GROWI → Slack direction
├── interfaces/               # TypeScript interfaces
├── filters/                  # Error filters
├── config/                   # Configuration files
│   ├── logger/               # Logging configuration
│   └── swagger/              # Swagger configuration
└── views/                    # EJS templates
```

## Architecture

### Message Flow

```
┌─────────┐     ┌────────────────┐     ┌───────┐
│  Slack  │ ←→  │ Slackbot Proxy │ ←→  │ GROWI │
└─────────┘     └────────────────┘     └───────┘
```

1. **Slack → GROWI**: Slack events/commands are received, validated, and forwarded to registered GROWI instances
2. **GROWI → Slack**: GROWI sends notifications/responses through the proxy to Slack

### Key Entities

| Entity | Description |
|--------|-------------|
| `Installation` | Slack app installation data (tokens, team info) |
| `Relation` | Maps GROWI instances to Slack workspaces |
| `Order` | Pending GROWI registration (GROWI URL and tokens); expires 10 minutes after creation |
| `SystemInformation` | System metadata |

## Middlewares

Middlewares are organized by direction:

- `middlewares/slack-to-growi/` - Process incoming Slack requests (signature authorization, URL verification, ...)
- `middlewares/growi-to-slack/` - Process requests from GROWI that are relayed to Slack

## API Endpoints

### Slack Events

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/slack/commands` | Slash commands |
| POST | `/slack/interactions` | Slack interactive components |
| POST | `/slack/events` | Slack event subscription endpoint |
| GET | `/slack/oauth_redirect` | OAuth redirect |

### GROWI Integration

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET / PUT / POST | `/g2s/*` | GROWI to Slack relay; see `src/controllers/growi-to-slack.ts` |

### Web Pages

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/` | Landing page |
| GET | `/term` | Terms of service (only when `OFFICIAL_MODE=true`) |
| GET | `/privacy` | Privacy policy (only when `OFFICIAL_MODE=true`) |

## Environment Variables

| Variable | Description |
|----------|-------------|
| `PORT` | Server port (default `8080`) |
| `SERVER_URI` | Public URI of this proxy; required at startup |
| `OFFICIAL_MODE` | `true` for the official bot: serves `/term` and `/privacy` and changes the registration guidance |
| `TYPEORM_CONNECTION`, `TYPEORM_HOST`, `TYPEORM_PORT`, `TYPEORM_DATABASE`, `TYPEORM_USERNAME`, `TYPEORM_PASSWORD` | MySQL connection (`src/Server.ts`) |
| `SLACK_CLIENT_ID` | Slack app client ID |
| `SLACK_CLIENT_SECRET` | Slack app client secret |
| `SLACK_SIGNING_SECRET` | Slack signing secret |
| `SLACK_INSTALLPROVIDER_STATE_SECRET` | State secret for the Slack OAuth install provider |

## Integration with GROWI

Shared Slack types and utilities live in `@growi/slack`, used by both this proxy
and `apps/app`. `apps/app` points at the proxy with `SLACKBOT_INTEGRATION_PROXY_URI`.

---

This service is deployed separately and requires its own MySQL database. It acts as a central hub for multiple GROWI instances to communicate with Slack.

# GROWI PDF Converter (apps/pdf-converter)

A microservice that converts the HTML files written by GROWI's page bulk export
into PDF files, using Puppeteer. It is deployed separately from the main GROWI
application. For local setup and the Docker image, see `README.md` and
`docker/README.md`.

## Technology Stack

| Component | Technology |
|-----------|------------|
| **Framework** | Ts.ED 8.x (Express-based TypeScript framework) |
| **PDF Generation** | Puppeteer ^23.1.1 with puppeteer-cluster |
| **API Documentation** | Swagger via @tsed/swagger (served at `/v3/docs`) |
| **Graceful shutdown** | @tsed/terminus (@godaddy/terminus) |

## Commands

```bash
pnpm run dev:pdf-converter          # Start dev server with nodemon
pnpm run lint                       # lint:typecheck + lint:biome
pnpm run test                       # Vitest (sets SKIP_PUPPETEER_INIT=true)
pnpm run build                      # Build for production
pnpm run start:prod                 # Start production server
pnpm run gen:swagger-spec           # Write the OpenAPI spec to specs/ (gitignored)
```

## Directory Structure

```
src/
├── index.ts              # Application entry point
├── server.ts             # Ts.ED server configuration
├── controllers/
│   ├── index.ts          # Controller exports
│   ├── pdf.ts            # POST /pdf/sync-job
│   ├── pdf.spec.ts       # Controller tests
│   └── terminus.ts       # Shutdown hooks (closes the Puppeteer cluster)
├── service/
│   ├── pdf-convert.ts    # Job tracking and Puppeteer PDF conversion
│   └── request-policy.ts # Which URLs a page being converted may fetch
└── bin/
    └── index.ts          # CLI commands (swagger generation)
```

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/pdf/sync-job` | Register or update a bulk-export job (`jobId`, `expirationDate`, `status`, optional `appId`) and return its status. The service converts the job's HTML files under `/tmp/page-bulk-export` to PDF. |

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | Server port | `3010` |
| `PUPPETEER_EXECUTABLE_PATH` | Chromium binary used by Puppeteer | `/usr/bin/chromium` in `.env` and the Docker image |
| `PUPPETEER_CLUSTER_CONFIG` | JSON merged into the puppeteer-cluster launch options (e.g. `maxConcurrency`); `puppeteerOptions` is ignored | unset (`maxConcurrency: 1`) |
| `SKIP_PUPPETEER_INIT` | Skip Puppeteer initialization (tests, swagger generation) | unset |

## Integration with GROWI

`apps/app` calls this service through `@growi/pdf-converter-client`, which orval
generates from `specs/v3/docs/swagger.yaml` (run `pnpm run gen:swagger-spec` here,
then the client package's `gen:client-code`). The caller is
`apps/app/src/features/page-bulk-export/server/service/page-bulk-export-job-cron/request-pdf-converter.ts`,
and the service URI is set with `BULK_EXPORT_PDF_CONVERTER_URI`.

## Testing

See `src/controllers/pdf.spec.ts` (Ts.ED `PlatformTest` with supertest).

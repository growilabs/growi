# Design Document

## Overview

**Purpose**: Backlinks gives every GROWI page a trustworthy "what links here" view and surfaces
broken/trashed outgoing links, so readers discover related content and editors stop silently
breaking references on rename or delete.

**Users**: Readers (discover related pages, judge importance), editors (see incoming references
before changing/renaming/deleting a page; spot their own broken outgoing links), administrators
(complete coverage of pre-existing content via an administrator-started backfill).

**Impact**: GROWI has no link index today — link handling is render-only and client-side. This
feature introduces a new server-side directed **link graph** (`PageLink`), kept current through
the existing page-lifecycle event bus and queried under the existing page-grant model. It adds
storage, one service, one read endpoint, one panel, and a background backfill job; it changes no
existing lifecycle, permission, or Markdown/wiki-link behavior. `pagelinks` is a **Prisma-only**
collection, so its indexes are provisioned by a migrate-mongo index migration (there is no mongoose
schema to build them on connect, and deploy never runs `prisma db push`).

### Goals

- Persist a directed link graph (`fromPage → toPath/toPage`) extracted from page bodies.
- Show permission-filtered backlinks per page in interactive time at ≥100,000 pages.
- Keep the graph accurate across create / update / delete / permanent-delete / subtree-delete,
  and across rename/move and trash/restore with no per-rename writes.
- Backfill all pre-existing pages idempotently.
- Indicate when a link's target is trashed (recoverable) or broken (permanently gone).

### Non-Goals

- Wiki-wide link health/analytics dashboard, visual link graph, outbound automation/webhooks.
- Any change to GROWI's permission model, page lifecycle, redirect behavior, or link syntax.
- A dedicated job queue or `worker_threads`/separate worker process — none exist in GROWI today.
  v1 uses the event-listener seam for live updates and an in-process `CronService` job for
  backfill. Moving Markdown parsing off the main thread (the only way to fully remove CPU
  contention during backfill) is explicitly deferred.
  - **Not excluded**: the lightweight *in-process* coalescing queue the live listener uses (a
    `Set<pageId>` drained under a duty-cycle pacing budget — see PageLinkService / Performance & Scalability). It is
    plain in-memory state on the same thread, not a durable queue, worker, or separate process, so
    it is consistent with this non-goal.
- A **blocking boot-time** backfill (a migrate-mongo data migration). Ruled out: it would take
  the wiki offline for the full backfill duration, which scales with page count and is
  unacceptable for large instances. Index creation is not boot-blocking in practice either — the
  index migration runs at boot but builds three indexes on a new, empty collection, which is
  effectively instant; it is the *data* backfill that had to move off the boot path.
- Indexing attachments or `/share/*` targets (only creatable GROWI pages are indexed).

## Boundary Commitments

### This Spec Owns

- The `PageLink` collection and its schema, indexes, and uniqueness invariant.
- Server-side extraction of internal page links from a revision body + the page's path,
  including links written as page permalinks (`/{pageId}`) and absolute URLs whose origin is
  this wiki (`app:siteUrl`).
- Resolution of a stored `toPath` to a target page `_id` (`toPage` cache), including redirect
  following and direct `_id` resolution when `toPath` is a permalink.
- Synchronization of `PageLink` rows in response to page-lifecycle events.
- The administrator-started backfill: a background job (a `CronService` poll starts a self-paced loop) that populates rows for pre-existing pages
  without taking the wiki offline. (The `pagelinks` indexes themselves come from the index
  migration — cheap on an empty collection — not from this job.)
- The read API + SWR hook + UI panel that present backlinks and forward-link health.

### Out of Boundary

- Emitting page-lifecycle events, and the page create/update/delete/rename logic itself
  (consumed read-only via `crowi.events.page`). The exceptions are B3.5's: the `copyDescendants`
  event that the duplicate module emits for backlinks (no existing event carries the copies' ids),
  and the rename's `updateMany` emit, moved before the redirect insert so that a failed insert
  cannot drop it.
- The grant/permission model and its condition generator (consumed via the shared viewer/grant
  filter — `PageQueryBuilder.addViewerCondition` / `generateGrantCondition`, as `findByIdsAndViewer`
  also does).
- Markdown/wiki-link parsing and link resolution rules (consumed via existing remark/rehype
  plugins; no syntax owned here).
- `PageRedirect` creation/cleanup (consumed read-only via
  `retrievePageRedirectEndpointsBatch`; see Modified Files — the batch static itself is owned
  by the model, not by this feature).

### Allowed Dependencies

- `@growi/core` utilities (`@growi/core/dist/utils`): `normalizePath`, `isCreatablePage`,
  `isPermalink`, `removeHeadingSlash`.
- Configuration: `crowi.configManager.getConfig('app:siteUrl')` — read-only, used solely to
  recognize absolute URLs that point back to this wiki (may be `undefined`).
- Renderer plugins: `pukiwiki-like-linker`, `relative-links`,
  `relative-links-by-pukiwiki-like-linker`, and `generateCommonOptions`'s plugin set.
- Mongoose models: `Page` (`isAccessiblePageByViewer`, `PageQueryBuilder.addViewerCondition` /
  `addConditionToExcludeTrashed`); Prisma extensions: `revisions` (latest body), `pageredirects`.
- `crowi.events.page` (subscribe only), apiv3 middleware (`accessTokenParser`, `loginRequired`, `adminRequired`),
  `getModelSafely`, `CronService` (node-cron base) and the
  admin Socket.IO channel for backfill progress (mirroring the page-bulk-export job).
- **Constraint**: dependency direction is one-way — backlinks depends on page/render/grant
  subsystems; none of them may import backlinks.

### Revalidation Triggers

Re-check this feature if any of the following change:

- `crowi.events.page` event names or payload shapes (esp. `create`, `update`, `revert`,
  `delete`, `deleteCompletely`, `syncDescendantsDelete`, `rename`, `updateMany`,
  `copyDescendants`).
- A page operation that writes pages in bulk without a per-page event, or a rename or duplicate
  path that stops emitting `rename` / `updateMany` / `copyDescendants` (B3.5): the pages it writes
  are not re-extracted.
- `PageQueryBuilder.addViewerCondition` / `addConditionToExcludeTrashed` / `generateGrantCondition`
  (and `Page.findByIdsAndViewer`) signatures or semantics.
- The remark/rehype link-resolution plugins' resolution rules or `pagePath` injection.
- `PageRedirect.retrievePageRedirectEndpoints` contract (it is now a lookup over
  `retrievePageRedirectEndpointsBatch`, but its signature and return shape are unchanged).
- `normalizePath` / `isCreatablePage` behavior.
- The `PageLink` schema, its `toPath` faithfulness rule, or the derived target-state contract
  (would force consumers of the read API to revalidate).
- The page-bulk-export job pattern / `CronService` base, or the backfill job's claim/progress
  contract (affects backfill resumability and multi-instance safety).
- `isPermalink` / `removeHeadingSlash` semantics, or GROWI's permalink convention (`/{pageId}`).
- The `app:siteUrl` config key, or `NextLink`'s own-host rule (`isExternalLink`: compares
  `baseUrl.host !== hrefUrl.host`) that link extraction mirrors for absolute URLs.

## Architecture

### Existing Architecture Analysis

- **No prior links infrastructure** — this is greenfield storage grafted onto existing seams.
- **Render pipeline is the single source of "what is a link"** — reusing it server-side keeps
  the index faithful to what the renderer shows and avoids a divergent parser.
- **Event bus is the integration seam** — `search.ts` already subscribes to `crowi.events.page`;
  backlinks follows that precedent, so `PageService` is not modified.
- **Grant filtering is centralized** — the shared viewer/grant filter (`addViewerCondition` /
  `generateGrantCondition`, as also applied by `findByIdsAndViewer`) is the only correct place to
  enforce visibility; the read path must route through it.

### Architecture Pattern & Boundary Map

```mermaid
graph TB
    subgraph Existing
        PageSvc[PageService]
        Bus[crowi events page]
        Render[remark rehype link plugins]
        Grant[Page viewer grant filter]
        Redirect[PageRedirect endpoints]
        Rev[Revision]
    end
    subgraph Backlinks
        Listener[PageLinkService listener]
        Extract[extractInternalLinkPaths]
        Resolve[resolveToPageIds]
        Model[PageLink model]
        Route[apiv3 backlinks route]
        Hook[useSWRxBacklinks]
        Panel[BacklinksPanel]
    end

    PageSvc --> Bus
    Bus --> Listener
    Listener --> Extract
    Extract --> Render
    Listener --> Resolve
    Resolve --> Redirect
    Resolve --> Grant
    Listener --> Model
    Route --> Model
    Route --> Grant
    Hook --> Route
    Panel --> Hook
    Listener -. reads body .-> Rev
```

**Architecture Integration**:
- **Selected pattern**: event-driven projection — `PageLink` is a read-optimized projection of
  page bodies, updated by listeners, queried directly for reads.
- **Domain boundaries**: extraction (body → paths), resolution (path → page id), persistence
  (`PageLink`), read (query + grant filter), presentation (panel) are separate single-purpose
  modules.
- **Existing patterns preserved**: event subscription (`search.ts`), model definition
  apiv3 factory routes, SWR hooks, `PageAccessoriesModal` tabs.
- **New components rationale**: each new file owns exactly one of the boundaries above.
- **Dependency direction**: `interfaces → model → {extract, resolve} → service → route → hook → UI`.
  Each layer imports only leftward.

### Technology Stack

| Layer | Choice / Version | Role in Feature | Notes |
|-------|------------------|-----------------|-------|
| Frontend | React + SWR (existing) | Backlinks panel + data hook | New tab in `PageAccessoriesModal`; reuse `PagePathLabel` (`@growi/ui`) |
| Backend / Services | Express apiv3 + a new `PageLinkService` | Read endpoint + event listeners | Listener wired in `crowi` setup like `search.ts` |
| Rendering | Existing unified remark/rehype plugins | Server-side link extraction | Node-compatible; trimmed processor (link plugins only) |
| Data / Storage | MongoDB via **Prisma** (`~/utils/prisma`) | `pagelinks` collection + indexes | Prisma-only collection: no mongoose schema, methods on a `Prisma.defineExtension` block; indexes provisioned by `migrations/20260901064500-add-indexes-to-pagelinks.js` (nothing runs `prisma db push`, so schema.prisma declares indexes but creates none) |
| Messaging / Events | `crowi.events.page` (Node EventEmitter) | Sync triggers | Subscribe only |
| Background job | `CronService` / node-cron (existing) as the start poll | Administrator-started backfill of pre-existing pages | Started from the admin settings (a request on the job document); self-paced loop, rest proportional to work per page; resumable; admin Socket.IO progress |

## File Structure Plan

### Directory Structure

Tests are co-located (`*.spec.ts` / `*.integ.ts`) and omitted below. Files marked **(B3)** belong to the
backfill.

```
apps/app/src/features/backlinks/
├── interfaces/
│   ├── page-link.ts              # IPageLink only
│   ├── backlink.ts               # read DTOs: IBacklink, IBacklinkResponse, ILinkTarget, LinkTargetState, IBacklinksIndexState
│   ├── page-link-backfill.ts     # (B3) scope kinds, job status, progress payload, admin state DTOs, failed-run retry schedule
│   └── backfill-start-request.ts # (B3) zod schema of the admin's start request (shared by route and client)
├── server/
│   ├── models/
│   │   ├── page-link.ts          # Prisma extension (Prisma.defineExtension) — the pagelinks model methods
│   │   ├── page-link-indexes.ts  # index declaration + ensurePageLinkIndexes (integ harness; production uses the migration)
│   │   ├── throw-on-write-errors.ts    # $runCommandRaw replies carry writeErrors/writeConcernError inside ok:1 — throw on both
│   │   ├── page-link-backfill-job.ts   # (B3) model for the backfill progress marker + atomic claim (multi-instance)
│   │   ├── parse-backfill-job-row.ts   # (B3) parses a raw job document returned by a write into the admin-state row
│   │   └── stored-backfill-scope.ts    # (B3) BackfillScope <-> the flat stored `requestedScope`, exhaustive over the kinds
│   ├── services/
│   │   ├── extract-internal-link-paths.ts  # pure: (markdown, pagePath, siteUrl?) => Promise<string[]> (resolved, deduped)
│   │   ├── target-page-resolution.ts   # toPaths -> Map<toPath, toPage id> (permalink by id | path lookup + redirect) — live path only
│   │   ├── page-link-sync.ts           # row ops: dropSelfLinks, syncOutboundLinks, reResolveByToPath, reconcileDeletedPages
│   │   ├── page-link-service-handlers.ts   # Crowi-free lifecycle handlers: drain-time upsert by id (re-read page + body -> extract -> resolve -> sync + re-resolve inbound), chunked delete reconcile with retry
│   │   ├── page-link-upsert-queue.ts   # coalescing queue (Set<pageId> + duty-cycle paced drain) — requirement 3.5
│   │   ├── upsert-queue-pacing.ts      # validates the configured pacing budget, per-value fallback to CONFIG_DEFINITIONS
│   │   ├── pacing-config.ts            # per-value validators of the configured pacing numbers, shared by the drain and the backfill
│   │   ├── find-user-group-ids-for-viewer.ts  # viewer's internal + external group ids, resolved once per request
│   │   ├── is-page-readable-by-viewer.ts      # viewed-page gate: Page.isAccessiblePageByViewer(..., true)
│   │   ├── find-backlinks.ts           # read query: backlink sources filtered by viewer grant
│   │   ├── find-forward-link-health.ts # read query: a page's trashed/broken outbound targets, viewer-filtered
│   │   ├── page-link-service.ts        # thin Crowi adapter: subscribes to crowi.events.page, owns config access, delegates
│   │   ├── duty-cycle-rest.ts          # pure: rest owed after measured work at a duty (shared by the drain and the backfill)
│   │   └── backfill/               # (B3) the backfill; index.ts re-exports what PageLinkService and the routes use
│   │       ├── range.ts            # pure: the walk's page filter; scope cutoff + coverage -> the run's updatedAt range; coverage after a run
│   │       ├── pacing.ts           # backfill config validation, rest with the page-rate floor, checkpoint cadence, lease length
│   │       ├── link-resolver.ts    # in-memory path->id map + permalink id set (one projection query per run)
│   │       ├── page.ts             # one page: body read, size cap, extract, resolve, write; bounded retries
│   │       ├── skipped-pages.ts    # pure: the skipped entries' done rule, the first claim's plan, a run's work set
│   │       ├── walkable-page-revisions.ts # the done rule's one query: entry pages' revisions, BACKFILL_PAGE_CONDITION applied
│   │       ├── run.ts              # one claimed run: first claim, plan, walk, endings
│   │       ├── run-plan.ts         # the first claim (cutoff/total, or the skipped run's work set) and the plan read back from the job
│   │       ├── walk.ts             # the paced walk: per-page treatment, fenced checkpoints with the entry merge
│   │       ├── cron.ts             # CronService start poll: in-process guard, claim, self-stop, admin progress emitter
│   │       ├── scope-request.ts    # validates the admin's start request (schema in interfaces/backfill-start-request.ts)
│   │       ├── admin-commands.ts   # Start / Stop / Resume as results the admin routes map to HTTP
│   │       ├── admin-state.ts      # the state the admin sees: the job document mapped, plus the not-included count GET adds
│   │       └── panel-state.ts      # the backlinks panel's coverage summary: one job read, no counts, no boot upsert
│   └── routes/
│       ├── backlinks.ts                # apiv3 route factory (GET) — getBacklinksHandlerFactory
│       └── backlinks-backfill-admin.ts # (B3) apiv3 admin routes: GET state, POST start (scope), POST stop, POST resume
└── client/
    ├── stores/
    │   ├── backlinks.ts                # SWR hook — useSWRxBacklinks
    │   └── backlinks-backfill.ts       # (B3) SWR hook for the admin state; polls while a run is requested, running, or failed with a retry due
    ├── hooks/
    │   ├── use-backfill-progress-socket.ts  # (B3) admin-socket progress -> state cache; revalidate when a run ends
    │   └── use-backfill-actions.ts     # (B3) POST start / stop / resume, refusals toasted
    ├── utils/
    │   ├── backfill-admin-view.ts      # (B3) pure: state -> which row of the admin-settings table, and its controls
    │   ├── backfill-progress.ts        # (B3) pure: the counts shown to the admin (percent capped until complete)
    │   ├── backfill-start-request.ts   # (B3) pure: scope picker input -> start body
    │   └── backlinks-index-notice.ts   # (B3) pure: the panel's coverage summary -> which notice, if any
    └── components/
        ├── BacklinksPanel.tsx          # incoming list + empty state + link-status-unavailable notice + index notice
        ├── BacklinksIndexNotice.tsx    # (B3) the panel's "index still building / partial" notice
        ├── LinkTargetsSection.tsx      # "outgoing links needing attention" section (forward-health rows)
        ├── BacklinkListItem.tsx        # one row (path label linking to /{pageId}, + target-state badge for forward-health rows)
        ├── BacklinksBackfillAdmin.tsx  # (B3) admin settings section: composes the parts below
        ├── BackfillStatusMessage.tsx   # (B3) the state line (not started, error and retry, stopped, coverage)
        ├── BackfillProgress.tsx        # (B3) processed of runTotal, percent, skipped pages
        ├── BackfillScopeForm.tsx       # (B3) scope picker + Start
        └── BackfillSkippedPagesForm.tsx # (B3) Start for skipped pages with the size-limit opt-in, or clearing their records

# Migration: apps/app/src/migrations/20260901064500-add-indexes-to-pagelinks.js provisions
# the three pagelinks indexes. Required because pagelinks is a prisma-only collection — no
# mongoose schema builds them on connect, and deploy never runs `prisma db push`. The
# migration deliberately repeats the list in page-link-indexes.ts rather than importing it
# (a migration is an immutable snapshot); the two are kept in step by the index-inventory
# assertion in page-link-read-perf.integ.ts. The backfill remains the online cron job
# above, not a migration.
```

### Modified Files
- `apps/app/src/server/crowi/index.ts` — instantiate and initialize `PageLinkService`
  (subscribe to events) in the page-service setup phase, mirroring `search.ts`; `setupCron()` calls
  `PageLinkService.startBackfillPoll()`, which schedules the backfill poll only while a run is
  outstanding.
- `apps/app/src/server/routes/apiv3/index.js` — register the backlinks route.
- `apps/app/src/server/service/page/duplicate/copy-descendant-batch.ts` and
  `apps/app/src/server/events/page.ts` — **(B3.5)** emit `copyDescendants` with a
  `PageCopyDescendantsEvent` (`{ pageIds }`) for each batch of copies a recursive duplicate stores
  (v5 and v4 both copy through `copyDescendantBatch`).
- `apps/app/src/server/service/page/index.ts` — **(B3.5)** `renameDescendants` and
  `renameDescendantsV4` emit `updateMany` before the redirect insert, not after it.
- `apps/app/prisma/schema.prisma` — **(B3)** the `pagelinkbackfilljobs` model and its stored
  `requestedScope` type; the run over skipped pages adds `skippedPageEntries`,
  `skippedRunStartedAt`, `skippedRunOverCapUntil` and the scope's `ignoreSizeCap`.
- `apps/app/src/interfaces/activity.ts` — **(B3)** the backfill's three admin audit actions
  (`ADMIN_BACKLINKS_BACKFILL_START` / `_STOP` / `_RESUME`, large action group), with their labels
  in every locale's `admin.json`.
- `apps/app/src/server/models/page-redirect.ts` — add `retrieveFromPathsRedirectingTo` (the reverse
  walk: which paths reach a given one) and re-implement `removePageRedirectsByToPath` over it, so
  that pipeline exists once as well. Add the `retrievePageRedirectEndpointsBatch`
  static (`$match: { fromPath: { $in } }` + the existing `$graphLookup`) and re-implement
  `retrievePageRedirectEndpoints` as a lookup over it. The batch static dedupes `fromPaths` and runs
  one aggregation per chunk of `FROM_PATHS_CHUNK_SIZE` (100), so callers never size their input. Adding it to the model rather than to this
  feature keeps one copy of the pipeline; the singular contract is unchanged for
  `page-data-props.ts`. Its duplicate-match handling is kept as-is — first match wins and a
  `logger.warn` names the `fromPath`. `fromPath` is unique-indexed, but MongoDB refuses to build a
  unique index over a collection that already holds duplicates (this one was populated by a data
  migration) and the app boots anyway, so duplicates are reachable; without the explicit first-wins
  the winner would be decided by aggregation order, which is not guaranteed. The depth cap is a
  parameter (`maxDepth`), not baked into the pipeline: `$graphLookup` is memory-bound at 100MB with
  no disk spill, so the save path passes `REDIRECT_CHAIN_MAX_DEPTH`, while page view passes nothing — a cap there would
  answer an old URL with a not-found once the chain outgrows it.
- `apps/app/src/client/components/Admin/App/AppSettingsPageContents.tsx` — **(B3)** mount
  `BacklinksBackfillAdmin` as a section of the App settings page, after the page bulk export
  section: a one-off data job beside the other ones there, with no new admin route or menu entry.
  Its strings are in every locale's `admin.json` (`backlinks_backfill.*`); the panel's notice
  strings are in `translation.json` (`backlinks.index_*`).
- `apps/app/src/client/components/PageAccessoriesModal/PageAccessoriesModal.tsx` (+ the
  modal-contents map in `apps/app/src/states/ui/modal/page-accessories.ts`) — add the **Backlinks**
  tab mapping to `BacklinksPanel`.

> Each file owns one responsibility. `extract-internal-link-paths.ts` is pure (its inputs are
> parameters; no config or DB access); `target-page-resolution.ts` is not — it reads `Page` and the
> Prisma `pageredirects` extension — but holds no state and is testable against a real collection.
> `page-link-service.ts` is the only framework adapter (event wiring, holding the backfill poll —
> started at boot or on the admin's request, see the Batch / Job Contract — and config access); it
> hands page ids to the queue and the handlers own the lifecycle logic.

## System Flows

### Save → extract → index (create / update / revert)
```mermaid
sequenceDiagram
    participant PS as PageService
    participant Bus as events.page
    participant Svc as PageLinkService
    participant Q as PageLinkUpsertQueue
    participant H as handlePageUpsertById
    participant Ext as extractInternalLinkPaths
    participant Res as resolveToPageIds
    participant DB as PageLink

    PS->>Bus: emit create/update/revert (page, user)
    Bus->>Svc: handler(page)
    Svc->>Q: enqueue(page id)
    Note over Q: coalescing window, then drain one page at a time
    Q->>H: pageId, app:siteUrl
    H->>H: re-read page and latest revision body from DB (decline STATUS_DELETED)
    H->>Ext: (body, page.path, siteUrl)
    Ext-->>H: deduped resolved internal paths
    H->>Res: all paths (one batch)
    Res-->>H: Map toPath to toPage id
    H->>DB: syncOutboundLinks (replace outbound rows for fromPage)
    H->>DB: reResolveByToPath(page.path) (re-resolve inbound rows)
    H-->>Q: extraction ms (the pacing input)
```

The queue carries ids only; the event payload's body is never used, so coalesced saves collapse to
one extraction over the latest stored state. Every upsert takes this one path — extraction, resolve,
`syncOutboundLinks`, and `reResolveByToPath` — whichever event enqueued it.

### Read backlinks (permission-filtered)
```mermaid
sequenceDiagram
    participant UI as BacklinksPanel
    participant API as backlinks route
    participant DB as PageLink
    participant Grant as viewer grant filter

    UI->>API: GET backlinks pageId
    API->>Grant: findUserGroupIdsForViewer (once per request)
    API->>Grant: isPageReadableByViewer(subject page)
    Grant-->>API: not readable -> 404 notfound_or_forbidden
    par findBacklinks
        API->>DB: find toPage == pageId -> fromPage ids
        API->>Grant: ids + user + groups (exclude trashed sources)
        Grant-->>API: readable active source pages
    and findForwardLinkHealth
        API->>DB: find fromPage == pageId -> outbound rows
        API->>Grant: trashed targets + user + groups
    end
    API-->>UI: { backlinks [pageId, path], linkTargets }; empty state if none
```

### Delete-family reconcile (uniform, state-based)
```mermaid
graph TB
    Ev[delete or deleteCompletely or syncDescendantsDelete] --> Chunk[abandon pending upserts, split ids into chunks, retry a failed chunk]
    Chunk --> Recon[reconcileDeletedPages chunk]
    Recon --> Check{page still exists}
    Check -- trashed --> Noop[no-op derived state shows trashed]
    Check -- gone --> Clean[delete outbound rows and null inbound toPage broken]
```

Key decisions: inbound links need no write on rename/move — `_id`-stable `toPage` plus
redirect-following resolution keep them valid (requirement 5). The moved pages' own relative links
do need one, and a rename gets it through `rename` and `updateMany` (see § PageLinkService,
Event Contract); permalink links
(`toPath = /{id}`) are immune by construction and need no redirect-following at all (5.4). Restore
needs no write for the *derived target state* — it reads the restored page's status. The restored
page's own *outbound* rows are re-extracted through the `revert` event, which enqueues it like any
other upsert.

## Requirements Traceability

| Requirement | Summary | Components | Interfaces / Flows |
|-------------|---------|------------|--------------------|
| 1.1 | Show list of linking pages | BacklinksPanel, route, PageLinkService.findBacklinks | Read flow |
| 1.2 | Recognize MD / wiki / raw-HTML anchors | extractInternalLinkPaths (+ render plugins) | — |
| 1.3 | Exclude external (diff-host) URLs / in-page fragments | extractInternalLinkPaths classifier | — |
| 1.4 | Ignore links inside code | extractInternalLinkPaths (HAST has no `<a>` in code) | — |
| 1.5 | One source listed once | unique `{fromPage,toPath}` + dedupe in extraction | Save flow |
| 1.6 | Exclude self-link (path or own permalink) | extractInternalLinkPaths (drop `toPath == page.path`) + sync (drop `toPage == fromPage`) | Save flow |
| 1.7 | Empty state | BacklinksPanel | Read flow |
| 1.8 | Show title + path | IBacklink DTO (`{pageId, path}` only); BacklinkListItem derives the title from the path (last segment, via `PagePathLabel`) | Read flow |
| 1.9 | Permalink (`/{id}`) link targets page by id | extractInternalLinkPaths (verbatim) + resolveToPageIds permalink branch | Save flow |
| 1.10 | Same-host absolute URL → internal | extractInternalLinkPaths classifier (`app:siteUrl` host match) | — |
| 1.11 | Unset `app:siteUrl` → absolute URLs not internal | extractInternalLinkPaths classifier (no base origin) | — |
| 2.1 | Only readable linking pages | findBacklinks → addViewerCondition (shared grant filter) | Read flow |
| 2.2 | Unreadable omitted from list and count | addViewerCondition + addConditionToExcludeTrashed (filter ids in-query) | Read flow |
| 2.3 | No leak of title/path/existence | DTO built only from filtered pages | Read flow |
| 2.4 | Grant change reflected | per-request filtering (no cached list) | Read flow |
| 3.1 | Create → backlinks appear | PageLinkService create event → queue → handlePageUpsertById | Save flow |
| 3.2 | Update add/remove → reflected | create/update/revert replace outbound rows (one upsert path) | Save flow |
| 3.3 | Deleted page not an active source | reconcile (permanent: remove rows; trashed: filtered at read) | Delete flow |
| 3.4 | <~1s at ≥100k pages | read path rides `toPage_1` (backlinks) and the `fromPage_1_toPath_1` prefix (forward health) | — |
| 3.5 | Bound extraction impact under save bursts | PageLinkService coalescing queue (`Set<pageId>` + paced drain) | Save flow |
| 4.1 | Administrator-started backfill | PageLinkBackfillCron (indexes via the `pagelinks` index migration) | Backfill flow |
| 4.2 | Backfilled == post-enablement | backfill reuses `extractInternalLinkPaths`; emits same rows as the live path | Backfill flow |
| 4.3 | Re-run / restart produces no duplicates | unique `{fromPage,toPath}` + upsert; resumable progress marker | Backfill flow |
| 4.4 | Limited backfill is complete for the pages in scope and says so | run scope resolved to a cutoff (`since` / newest N); `coverage` / `coveredSince` on the job; backlinks panel shows a partial-index state | Backfill flow |
| 4.5 | Admin starts it from the admin settings and picks the scope | admin start endpoint (`adminRequired`) writes `requestedScope`; `BacklinksBackfillAdmin` scope picker | Backfill flow |
| 4.6 | Progress shown while running; no second run | admin Socket.IO progress; start endpoint rejects while a run is active (status check); the atomic claim keeps one loop running | Backfill flow |
| 4.7 | Partial coverage shown; wider re-run possible | `coverage` / `coveredSince` on the job; a run walks only the uncovered gap | Backfill flow |
| 4.8 | Full coverage stated; no start offered | `coverage: all` with no skipped page recorded -> status line only; start endpoint rejects a date scope at `all` | Backfill flow |
| 4.9 | Admin can stop a run and continue it | `stopRequested` checked at each checkpoint; `stopped` status keeps the marker; resume re-requests the stored run | Backfill flow |
| 4.10 | Processed / total while running; pages not included after a partial run | `runTotal` stored at the first claim; the uncovered count computed when the state is read, for a partial coverage only | Backfill flow |
| 4.11 | Skipped pages recorded until indexed, saved or gone | `skippedPageEntries` on the job document, merged at each checkpoint; the done rule applied when the entries are read | Backfill flow |
| 4.12 | Not-indexed count in the admin settings | admin GET counts the entries not yet done | Backfill flow |
| 4.13 | A run over skipped pages only, at any coverage | the `skipped` scope; the start endpoint accepts it at `all` | Backfill flow |
| 4.14 | Opt-in: index over-limit pages too, at most 100 per run | `ignoreSizeCap` on the `skipped` scope; the over-limit cutoff fixed at the first claim | Backfill flow |
| 4.15 | Failed pages retried in every run over skipped pages | the work set takes every `failed` entry | Backfill flow |
| 5.1 | Links survive rename/move | resolveToPageIds redirect-following + `_id`-stable cache | Reconcile notes |
| 5.2 | Descendants re-associated | same (each descendant keeps `_id`) | Reconcile notes |
| 5.3 | Unresolvable move → broken | absent from the resolveToPageIds map → `toPage: null` → broken state | Read flow |
| 5.4 | Permalink links rename-immune (no re-association) | resolveToPageIds permalink branch + `_id`-stable `toPath`/`toPage` | Reconcile notes |
| 6.1 | Soft-delete target → trashed | derived state from target status | Delete flow |
| 6.2 | Permanent-delete target → broken | reconcile nulls inbound `toPage` | Delete flow |
| 6.3 | Restore → normal | derived state (no write) | Delete flow |
| 6.4 | Indicate trashed/deleted target on viewed page | forward-health read (fromPage=X) → `linkTargets` on the backlinks endpoint → `useSWRxBacklinks` → LinkTargetsSection + badge; `null` → "link status unavailable" notice | Read flow |

## Components and Interfaces

| Component | Layer | Intent | Req | Key Dependencies (P0/P1) | Contracts |
|-----------|-------|--------|-----|--------------------------|-----------|
| pagelinks (PageLink) model | Data | Persist directed link edges | 1.5,3.x,4.3 | Prisma client extension (P0), pagelinks index migration (P0) | State |
| extractInternalLinkPaths | Server logic | Body+path+siteUrl → resolved internal paths | 1.2–1.6, 1.10, 1.11 | render plugins, isCreatablePage, normalizePath, isPermalink, app:siteUrl (P0) | Service |
| resolveToPageIds | Server logic | paths → toPage ids, batched (incl. permalink by id) | 1.9, 5.x | Page.find by _id/path, PageRedirect.retrievePageRedirectEndpointsBatch, isPermalink (P0) | Service |
| PageLinkService | Server service | Subscribe to events, sync index, query backlinks | 1.1,2.x,3.x,5,6 | events.page (P0), PageQueryBuilder.addViewerCondition (P0) | Service, Event |
| getBacklinksHandlerFactory (routes/backlinks.ts) | API | Read endpoint — viewed-page gate, incoming backlinks **+ forward-link health** | 1.1,1.7,2.x,6.4 | apiv3 middleware (P0), PageLinkService (P0), isPageReadableByViewer (P0) | API |
| useSWRxBacklinks | Client store | Fetch backlinks **+ link targets** | 1.1,6.4 | apiv3Get (P0) | Service |
| BacklinksPanel / LinkTargetsSection / BacklinkListItem | UI | Render list, empty state, link-status notice, target-state badge | 1.1,1.7,1.8,6.4 | useSWRxBacklinks, PagePathLabel (P1) | — |
| PageLinkBackfillCron | Batch | Populate pre-existing pages (self-paced, resumable, throttled, online) | 4.1,4.2,4.3,4.4,4.6,4.7,4.9 | CronService (P0), extractInternalLinkPaths (P0), Revision, in-memory path→id map (P0) | Batch, State |
| backlinks-backfill-admin (routes) / BacklinksBackfillAdmin | API / UI | Start, observe, stop and resume the backfill from the admin settings | 4.5,4.6,4.7,4.8,4.9,4.10 | apiv3 middleware incl. `adminRequired` (P0), PageLinkBackfillJob (P0), admin Socket.IO channel (P1) | API |

### Data / Server logic

#### PageLink model

| Field | Detail |
|-------|--------|
| Intent | Authoritative directed link edge: `fromPage` links to `toPath` (faithful to body), cached to `toPage` |
| Requirements | 1.5, 3.1–3.3, 4.3 |

**Responsibilities & Constraints**
- `toPath` is the **source of truth** (exactly what the body resolves to); `toPage` is a derived
  `_id` cache, always computed from `toPath`, never the reverse.
- Invariant: at most one row per `(fromPage, toPath)` (unique index) → requirement 1.5.
- `toPage` is `null` **only** when no live page and no redirect chain resolves `toPath`.
- For a **permalink** row, `toPath` is the resolved `/{pageId}` and `toPage` is the page with that
  `_id` (or `null` if no such page exists); this row is rename-immune by construction (5.4).

**Contracts**: State [x]

##### State Management
- **Prisma-only collection.** `pagelinks` is declared in `apps/app/prisma/schema.prisma` and its
  model methods live in a `Prisma.defineExtension` block (`server/models/page-link.ts`) — there is no
  mongoose schema and no `getOrCreateModel`. It joins the repo's prisma-only pattern
  (`auditlog_es_sync_status`, `changestream_resume_tokens`) rather than the mongoose-schema-plus-
  extension shape the `mongoose-to-prisma` skill produces for models that predate Prisma, because it
  is greenfield and unshipped. No `__v`: nothing has ever written it through mongoose.
- Row shape (`interfaces/page-link.ts`; `Types.ObjectId` is the id type the rest of the server passes
  around, not a mongoose data-access dependency):
```typescript
interface IPageLink {
  fromPage: ObjectId;        // ref Page, required
  toPath: string;            // canonical resolved path, required
  toPage: ObjectId | null;   // ref Page cache, default null
}
```
- Indexes — **three**, provisioned by `migrations/20260901064500-add-indexes-to-pagelinks.js`
  (`prisma db push` is never run, so schema.prisma's `@@index`/`@@unique` describe them but create
  nothing): unique `fromPage_1_toPath_1`, `toPage_1`, `toPath_1`. There is deliberately **no
  standalone `fromPage_1`** — `fromPage` is the compound's prefix, so every `fromPage`-only lookup
  already rides it and a separate index would be dead weight. `fromPage_1_toPath_1` is a correctness
  constraint, not tuning: `replaceOutboundLinks` upserts against that filter.
- Model methods: `replaceOutboundLinks(fromPageId, resolvedRows)`, `findBacklinkSources(toPageId)`,
  `repointInboundLinks(toPath, toPage)`, `removeLinksForPages(pageIds)`.
- **Raw-command rule.** Several of these use `client.$runCommandRaw` because Prisma's query API
  cannot express what they need (no bulk-upsert API; `repointInboundLinks` needs a pipeline update).
  MongoDB reports per-statement failures *inside* an `ok: 1` reply, so **every raw write passes its
  reply through `throwOnWriteErrors`**, which throws on both `writeErrors` and `writeConcernError` —
  parity with the `bulkWrite(..., { ordered: true })` these replaced, which threw on both. Do not add
  try/catch at call sites; `PageLinkUpsertQueue` is the error boundary.
- `repointInboundLinks` is the write half of re-resolve-by-path: it points the rows matching
  `toPath` at an already-resolved `toPage` (`null` = broken) and resolves nothing itself. The
  resolution lives in the `reResolveByToPath` **service** (page-link-sync), mirroring the
  `syncOutboundLinks` / `replaceOutboundLinks` split — so the derived `toPage` is always what the
  shared resolver reports, never a value the caller supplies. The method **clears** the row whose own
  source is the target (a page is never its own backlink) rather than skipping it — skipping would
  preserve whatever page occupied the path when that source was last saved, leaving it listed as a
  backlink of a page its body no longer points to. The row itself is cleared, not deleted: row
  existence stays owned by `replaceOutboundLinks`, and `dropSelfLinks` removes it on the source's
  next save.
  - A self row therefore reads as `broken` under the derived target state below (`broken :=
    toPage == null`), even though the path resolves. It is transient — `dropSelfLinks` removes the
    row on the source's next save — so `findForwardLinkHealth` must not report it as broken.
  - Both arguments are validated: `toPath` unless it is a non-empty string, `toPage` unless it is an
    ObjectId or null. Neither is protected downstream — `toPath` becomes a query filter where an
    operator object would match every row, and `toPage` goes into an aggregation pipeline, which is
    not type-checked, so an expression object there would be evaluated into the column. (The
    validation matters *more* under Prisma than it did under mongoose: this is a `$runCommandRaw`
    pipeline update, so nothing casts either argument on the way to the server.)
  - The two writes are one pipeline update, so a row is never momentarily its own backlink and a
    failure cannot leave it that way.
- `removeLinksForPages` is the delete-side primitive, and like the other two it is named for
  its mechanism, not for the decision: it writes unconditionally, and the trashed-vs-gone decision
  lives in the `reconcileDeletedPages` **service**. Both names exist on purpose — same split
  as `syncOutboundLinks` / `replaceOutboundLinks` and `reResolveByToPath` / `repointInboundLinks`.
- It is **two writes, not one**: delete the gone pages' outbound rows (`fromPage $in ids`), then null
  every inbound cache pointing at them (`toPage $in ids` → `toPage: null`), which is what makes those
  rows read as `broken`. Outbound goes first because those are the rows that have lost their source
  and could still be surfaced as a phantom backlink. No new index — both filters ride existing ones
  (`fromPage_1_toPath_1` by prefix, `toPage_1`).
  - **The two halves cannot use the same API, and this was measured, not assumed.** The delete is
    plain `deleteMany` through the Prisma query API (verified working). The inbound null **must** be
    `$runCommandRaw` + `throwOnWriteErrors`, for two independent reasons: `pagelinks.updateMany`'s
    generated data input accepts **only `toPath`** — the relation scalars are not settable through it
    (`Unknown argument 'toPageId'`), nor via the relation (`toPage: { disconnect: true }`) — **and**
    the client-wide `$allModels.update` and `$allModels.updateMany` extensions in `utils/prisma.ts`
    inject `v: { increment: 1 }` for mongoose optimistic-concurrency parity, a field this prisma-only
    collection deliberately does not have. So *any* update on `pagelinks` through the query API is a
    `PrismaClientValidationError`; the raw command is the only route, independent of whether a
    pipeline update is needed. (No prisma-only, `v`-less model had ever been updated before this, so
    the trap was unexercised.)
  - No argument validation, unlike `repointInboundLinks`: every id is stringified and then wrapped as
    `$oid` (or cast by Prisma), so an operator object from an untyped caller cannot reach a filter
    position — it degrades to a malformed id the server rejects.
  - Not a transaction: the index is a derived cache, the two halves are independently idempotent, and
    staying single-command-per-write keeps the collection standalone-MongoDB compatible (the same
    trade `replaceOutboundLinks` documents).
- **Batching is the caller's job, not the primitives'.** Every write primitive here sends its whole
  work-set in a single command — `removeLinksForPages` puts all of `pageIds` in one `$in`,
  `replaceOutboundLinks` emits one update statement per extracted row plus a `$nin` over every path.
  A large enough work-set therefore approaches MongoDB's 16MB command cap (and, for
  `replaceOutboundLinks`, the 100,000-statement batch cap), and the command is rejected whole: the
  write throws and the rows stay stale until the next save or a backfill — loud, and self-healing,
  but a real gap in the meantime. None of the primitives chunk internally, deliberately: **the
  precondition, not the loop, is the contract** — it is stated on `removeLinksForPages`' JSDoc for
  the next caller to find — and chunking belongs to whichever caller can see the payload size.
- **Delete-family payloads are not uniformly bounded, so the handlers chunk — every delete-family
  event, not only `syncDescendantsDelete`.** The recursive complete-delete and empty-trash paths in
  `PageService` funnel through `createBatchStream(BULK_REINDEX_SIZE)` (100) before
  `deleteMultipleCompletely` fires `syncDescendantsDelete`, so their payloads are capped. Group
  deletion is not: `handlePrivatePagesForGroupsToDelete` (action `delete`) loads every private page
  granted to the deleted groups with an unbounded `Page.find` and passes them to
  `deleteMultipleCompletely` in one call, so a single `syncDescendantsDelete` payload can carry
  thousands of pages. `handlePagesDelete` therefore splits whatever payload it receives into chunks
  of `BULK_REINDEX_SIZE` and calls `reconcileDeletedPages` once per chunk, sequentially. All three
  delete-family events (`delete`, `deleteCompletely`, `syncDescendantsDelete`) route through it, so
  none depends on how the emitting `PageService` caller assembles its pages; the unbounded
  `Page.find` itself is a `PageService` memory concern outside this feature's boundary.
- **A failed chunk is retried, then left for the backfill.** `reconcileDeletedPages` is attempted up
  to `MAX_RETRY_ATTEMPTS` (5) times in total per chunk, resting `RETRY_BACKOFF_MS` (5000 ms) between
  attempts; if every attempt fails the chunk's page ids are logged at error and the remaining chunks
  are still processed.

#### extractInternalLinkPaths

| Field | Detail |
|-------|--------|
| Intent | Pure function: `(markdown, pagePath, siteUrl?) => Promise<string[]>` of deduped, resolved, internal page paths |
| Requirements | 1.2, 1.3, 1.4, 1.5, 1.6, 1.10, 1.11 |

**Contracts**: Service [x]

##### Service Interface
```typescript
function extractInternalLinkPaths(markdown: string, pagePath: string, siteUrl?: string): Promise<string[]>;
```
- **Async because the markdown stack is lazy-loaded**: this module sits in the server boot graph
  (crowi → PageLinkService → handlers), so the unified / remark / rehype plugins are pulled in with
  dynamic `import()` inside the function instead of at top level (~16 MiB RSS otherwise paid by every
  deployment). Extraction runs off the request path on the drain timer, so the first-load cost is not
  user-visible. Guarded by `no-eager-markdown-imports.spec.ts`; see `.claude/rules/server-boot-imports.md`.
- **Mechanism**: run a trimmed unified processor reusing `pukiwikiLikeLinker` (remark),
  `remark-rehype` (`allowDangerousHtml`), `rehype-raw`, `relativeLinksByPukiwikiLikeLinker({ pagePath })`,
  `relativeLinks({ pagePath })`, then a terminal collector over `selectAll('a[href]')`.
  Note `relativeLinks` resolves **relative** hrefs to `/`-paths but **leaves absolute `http(s)://`
  URLs untouched**, so the collector must classify each `href` itself.
- **Per-href classification** (in the collector):
  - in-page fragment (`#…`) → drop (1.3).
  - everything else is classified **by host**, not by scheme: parse with a fixed sentinel base
    (`new URL(href, RELATIVE_BASE)`, where `RELATIVE_BASE` is `https://relative.invalid`), wrapped in
    try/catch (a parse error drops the link). A relative or root-absolute href resolves onto the
    sentinel host and is internal by construction, permalink `/{id}` included. Otherwise the link is
    internal **iff** `siteUrl` is set, parses, **and** `u.host === new URL(siteUrl).host` (1.10);
    any other host is dropped as external (1.3). Host comparison (not origin) mirrors `NextLink`:
    scheme and port differences are ignored. An unset or unparseable `siteUrl` means no absolute URL
    is internal (1.11). `mailto:` and protocol-relative hrefs need no special case — their host does
    not match, so they fall out as external.
- **Postconditions** (each returned path): `new URL(href, base).pathname` strips `?query`/`#anchor`;
  `decodeURIComponent` is applied to the pathname (a link with a malformed escape is dropped), so the
  stored `toPath` is the literal page path and matches `Page.path`; then
  `normalizePath` applied; passes `isCreatablePage` (a bare-ObjectId permalink path `/{id}` passes
  this gate, so permalink targets are returned verbatim and resolved by id downstream — 1.9); not
  equal to `normalizePath(pagePath)` (path self-link excluded, 1.6 — a **permalink** self-link is
  dropped at sync, see PageLinkService); list deduped (1.5).
- **Excluded**: different-host absolute URLs (1.3, 1.11) and in-page `#` anchors (1.3). Exclusion
  is purely by host/fragment, **independent of authoring form** — a same-host absolute URL is
  internal (1.10) whether written as `[x](url)` or as a bare autolink (both are `<a href>` in the
  HAST and indistinguishable); links in code spans/blocks never appear as `<a>` (1.4).
- **Purity**: `siteUrl` is an injected parameter; the function does not read `configManager` itself.
- Skip `sanitize`/`katex`/`math` plugins — only link resolution is needed.

#### resolveToPageIds

| Field | Detail |
|-------|--------|
| Intent | Resolve a page's extracted `toPath`s to target page `_id`s in one batch — by id for permalinks, else by path/redirect |
| Requirements | 1.9, 5.1, 5.2, 5.3, 5.4 |

**Contracts**: Service [x]

##### Service Interface
```typescript
function resolveToPageIds(paths: string[]): Promise<Map<string, ObjectId>>;
```
- **Batched.** A page carries many links and every save re-resolves all of them, so the resolver
  takes the whole set and answers with one `$in` query per stage. Keys are always the **input**
  string, never a redirect endpoint, so a caller's stored `toPath` stays faithful to the body.
  Inputs that resolve to no page are absent from the map (the `null` of the singular form).
  Resolving per link would make the number of DB round-trips scale with a page's link
  count, which the coalescing drain (3.5) exists to bound.
- Order, applied to the batch: **(0)** inputs where `isPermalink` → one `Page.find({_id: {$in}})`
  (the id *is* the target; no path lookup, no redirect-following). **(1)** the rest → one
  `Page.find({path: {$in}, $or: [{isEmpty: false}, {isEmpty: null}]})` (the module's private
  `findPagesByPath`, not `Page.findByPath`) — the `isEmpty`
  clause matches `findByPath`, including the v4-compat `null` — **and**, concurrently,
  `PageRedirect.retrievePageRedirectEndpointsBatch(nonPermalinkPaths, REDIRECT_CHAIN_MAX_DEPTH)` (redirects are looked up for non-permalink paths only) → **(2)** a path with a redirect
  resolves at `end.toPath`, a path without one resolves at its own live page → **(3)** else absent.
  Step (2) needs one more path query, but only for endpoints step (1) did not already answer.
- Always read `.end.toPath` (handles A→B→C via `$graphLookup`).
- **A redirect on the path outranks a live page at it**, because that is what page view does:
  `resolvePathAndCheckIdentical` (`pages/[[...path]]/page-data-props.ts`) overwrites the requested
  path with `chains.end.toPath` whenever a redirect exists, without ever looking for a live page at
  the requested path. A live page and a redirect can coexist at one path in two ways: the v5 create
  deletes the redirect from a sub-operation that is not awaited and logs rather than retries its
  failure (fixed separately in #11683), and `createV4` — taken whenever `app:isV5Compatible` is
  false — never touches `PageRedirect` at all, which makes the coexistence ordinary rather than
  exceptional on a not-yet-migrated install. Matching the precedence is what keeps a backlink from
  being filed under a page no click reaches. This is why the redirect lookup cannot stop at the paths
  that missed: a live hit does not settle the answer.
  - **Cost, accepted deliberately**: one aggregation on every save of a page that has links, and
    three concurrent queries instead of two when everything resolves. Restoring live-page-first to
    win that query back reintroduces the disagreement, and #11683 does not make it safe — the v4
    path above is unchanged.
- **Cycles resolve one hop, they do not fall out as unresolved.** `$graphLookup` visits each
  document once, so a cycle brings the walk back to the starting document, which is then the
  deepest hop — `end` collapses to `start`. Never a hang, and page view lands on the same hop
  because it reads the same static.
- **Redirect following lives on the model, not here.** `retrievePageRedirectEndpointsBatch` is a
  `PageRedirect` static (`server/models/page-redirect.ts`) and the singular
  `retrievePageRedirectEndpoints` is a lookup over it, so the `$match` + `$graphLookup` pipeline
  and the deepest-hop rule exist exactly once and cannot drift between the page-view redirect and
  the link index. Note that sharing the pipeline only makes the two agree about *where a chain
  ends*; the live-page-versus-redirect precedence above is a separate decision this resolver has
  to make deliberately. This resolver only projects `end.toPath` out of the result.
- **The depth cap is the caller's, not the pipeline's.** The save path passes `REDIRECT_CHAIN_MAX_DEPTH`
  because it runs on every save and `$graphLookup` is memory-bound at 100MB with no spill to disk.
  Page view calls the same static with no cap: shortening a chain there would answer an old URL
  with a not-found for a page that was renamed more times than the cap.
- **Breadth is bounded by the model, not here.** The depth cap limits how far one chain is walked;
  `retrievePageRedirectEndpointsBatch` itself dedupes `fromPaths` and runs one aggregation per chunk
  of `FROM_PATHS_CHUNK_SIZE` (100), so the number of chains walked in one `$graphLookup` stage is
  bounded as well and the resolver passes every link path on the page without sizing its input.
- **Permalink targets are the strongest case (1.9, 5.4)**: `toPath` already encodes the immutable
  `_id`, so `toPage` is permanent and immune to rename/move/redirect — it never needs
  redirect-following or re-resolution. (`isPermalink` has already validated a 24-hex ObjectId, so the
  id lookup is safe.)
- **Live path only.** This resolver runs on create/update and on the read path, where a per-page
  batch is negligible. The **backfill must NOT call it per page either** — at millions of pages that
  is millions of DB round-trips. Backfill resolves against an in-memory `{path → _id}` map built once
  (see PageLinkBackfillCron) and skips redirect-following (stragglers self-heal on the next
  edit/read).

#### PageLinkService (event listener + read)

| Field | Detail |
|-------|--------|
| Intent | Subscribe to page events, keep `PageLink` in sync, serve backlinks & forward-health reads |
| Requirements | 1.1, 2.x, 3.x, 5, 6 |

**Dependencies**
- Inbound: `crowi.events.page` events (P0).
- Outbound: `extractInternalLinkPaths`, `resolveToPageIds`, `PageLink` model,
  `PageQueryBuilder.addViewerCondition` + `addConditionToExcludeTrashed` (P0); `Page` and the
  latest revision's body, both re-read from the DB at drain time (P0).

**Contracts**: Service [x] / Event [x]

##### Event Contract
- Subscribed events (wired in `crowi` setup like `search.ts`):
  - `create (page, user)`, `update (page, user)`, `revert (page, user)` → `enqueue(page._id)`; the
    drain runs one upsert path for all three: extract the body → resolve → `syncOutboundLinks` →
    `reResolveByToPath(page.path)` (correct stale caches from a prior occupant — match on
    `toPath`, not `toPage:null`; and on every path whose redirect chain reaches it, since those
    rows resolve here too). `reResolveByToPath` runs for every upsert, not only on create: a
    restore or a rename-by-update changes which page occupies a path. `revert` is the restore
    event; it is how a restored page's own outbound rows are re-extracted.
  - `rename ({ page, oldPath, newPath, user })` → `enqueue(page._id)`;
    `updateMany (pages, user, extras)` → `enqueue` each non-empty page of the batch (the pages a
    rename moved, still at their old paths: the drain re-reads them); `copyDescendants ({ pageIds })`
    → `enqueue` each id (the copies one batch of a recursive duplicate stored, emitted by
    `copyDescendantBatch` right after the insert). So the pages a rename or duplicate wrote in bulk
    run the same upsert path page by page, and only those: the moved pages' relative links and the
    copies' outbound and inbound rows. No body-size cap, unlike the backfill: the drain's per-page
    rest keeps the worst stall at one page's extraction, as for a normal save. Rationale and costs:
    research.md, subtree-events decision.
  - Note: handlers call the `syncOutboundLinks` / `reResolveByToPath` **services** (which drop
    self-links and resolve the target, then persist), never the raw
    `PageLink.replaceOutboundLinks` / `PageLink.repointInboundLinks` model statics directly.
  - `delete (targetPage, deletedPage, user)`, `deleteCompletely (page, user)`,
    `syncDescendantsDelete (pages[], user)` → `abandon(ids)` on the queue, then
    `handlePagesDelete(ids)`: chunks of `BULK_REINDEX_SIZE`, each passed to
    `reconcileDeletedPages`, retried up to `MAX_RETRY_ATTEMPTS` (5) with `RETRY_BACKOFF_MS`
    (5000 ms) between attempts (see § PageLink model). Every delete-family payload is chunked.
- Ordering/delivery: listeners run asynchronously after the lifecycle op (fire-and-forget, like
  search indexing); the index trails the HTTP response by that window. No cross-event ordering
  assumptions; handlers are idempotent.
- Write-side coalescing (requirement 3.5): `create`/`update` do **not** extract inline in the event
  callback. They mark the page dirty (`Set<pageId>` — ids only, never the event's document or body)
  and a drain timer fires after the coalescing window (`backlinks:drainIntervalMs`), running the
  upsert handler once per page with the **latest** page and revision body (re-read from the DB at
  drain time, never taken from the event payload). This is safe because the
  upsert is idempotent last-writer-wins, so intermediate saves carry no information. Properties:
  - **Same page saved repeatedly** → the `Set` collapses it to one extraction run.
  - **Many distinct pages saved at once** → the drain rests after each page in proportion to the
    extraction time it measured, so a burst of full-body parses is spread over time by cost instead
    of blocking the single JS thread back-to-back. Cost, not page count, is the unit — see the
    write-path pacing note under Performance.
  - **Delete supersedes a pending upsert**: a `delete`-family event for a page `abandon()`s it —
    removing it from the dirty set, its retry state, and any in-flight drain's retry set — and routes
    to `reconcileDeletedPages(ids)` instead, so a stale upsert never re-creates
    rows for a gone page — the upsert path uses `upsert: true`, so those would be orphan rows a
    reader could surface as phantom backlinks. `abandon()` narrows the window without closing it: a
    call already in flight cannot be recalled. The drain therefore also re-reads the page by id and
    declines one that is now `STATUS_DELETED` (keyed on deleted rather than published because a
    legacy page's `null` status means published), and a page missing at drain time is skipped.
    Clearing the rows a trashed page already owned is `reconcileDeletedPages`'s job, not the
    drain's.
  - **Best-effort, per-instance**: the set is in-memory. A restart drops pending work (that page
    self-heals on its next edit or via backfill); in multi-instance deployments the set is
    per-instance, which is safe (idempotent) but only coalesces per instance.

##### Service Interface
```typescript
findBacklinks(toPageId: ObjectId, user: IUser | null, userGroups: ObjectIdLike[] | null): Promise<IBacklink[]>;
findForwardLinkHealth(fromPageId: ObjectId, user: IUser | null, userGroups: ObjectIdLike[] | null): Promise<ILinkTarget[]>;
```
- `findBacklinks`: `findBacklinkSources(toPageId)` → ids → route them through the shared
  viewer/grant filter (`PageQueryBuilder.addViewerCondition` — the same grant logic
  `findByIdsAndViewer` runs internally, unioning the viewer's normal and external user groups) with
  `addConditionToExcludeTrashed` to **exclude trashed source pages in-query** — and, while
  `security:disableUserPages` is on, `addConditionToListByNotMatchPathAndChildren('/user')`, since that
  setting sits outside the grant model and a public user page would otherwise still be listed — then
  `.select('_id path').lean()` and map to `IBacklink` (2.1–2.3). Empty array when none (1.7). The builder is used directly rather
  than the `findByIdsAndViewer` static so trashed exclusion happens in the DB (see risk note below)
  and so only the two fields the DTO needs are hydrated — this keeps the read to the two indexed
  queries described under Performance & Scalability.
- `findForwardLinkHealth`: rows where `fromPage == X`; derive each target's
  `LinkTargetState` (`toPage == null` → `broken`; target trashed → `trashed`; else `normal`);
  return the `trashed`/`broken` rows as `ILinkTarget` for the editor's attention (6.4).
  - **Viewer filtering is required here, unlike `findBacklinks`' source filtering.** `ILinkTarget`
    carries the target's `path`, and since resolution follows the rename chain, a `toPage` may
    point at a page that has since moved into an area the viewer cannot read — so the *target* set
    must go through the shared viewer/grant filter before the DTO is built, or this endpoint leaks
    private paths to anyone who can read the linking page. Resolution itself is grant-blind by
    design (it must match what a click does, and the live path lookup was always grant-blind), so
    the filter belongs on this read path, not in `resolveToPageIds`.
  - **One query does both jobs for `trashed`.** Finding `trashed` targets needs the target page's
    `status`, and the leak fix needs the target pages run through the grant filter — that is the
    *same* set of documents, so it is a single `Page` query, not a grant query plus a status round
    trip. Shape: the non-null `toPage` ids → `PageQueryBuilder(Page.find({ _id: { $in: targetIds }, status: deleted }))`
    → `addViewerCondition(user, userGroups, true)` → `.select('_id path')`. Every returned document is a `trashed`
    target; the status condition runs in the query so healthy targets — usually nearly all of them —
    are never sent back.
  - **A second query settles whether each cached target exists at all** (`findDanglingTargets`):
    `Page.find({ _id: { $in: <every non-null toPage> } }).select('_id')`, with **no** viewer
    condition and no status condition. It runs alongside the `trashed` query, so a read costs the
    outbound-row read plus these two `Page` queries, and the second one *does* return the healthy
    targets' ids (a bare `_id` each). The existence test must not see the grant filter — see the
    omission bullet below.
  - **`broken` rows (`toPage == null`) need no page lookup to be classified**, but a self-row filter
    still resolves their paths (`findPathsResolvingTo`) so a transient self row is not reported.
  - **It cannot reuse `buildVisibleSourcesQuery`.** That builder calls
    `addConditionToExcludeTrashed()`, and trashed targets are exactly what this read reports — so
    forward-health builds its own query that applies the grant condition **only**, plus the
    trashed-status condition. It lives in `find-forward-link-health.ts`, its only consumer.
  - **`path` is asymmetric by construction.** For a `trashed` (or `normal`) row it is the target
    page's *current* `path` from that query; for a `broken` row there is no page, so it is the row's
    own `toPath` — faithful to what the body actually links to. That is also why a broken row leaks
    nothing: `toPath` is text the linking page's own author wrote.
  - **A non-null `toPage` absent from the grant-filtered `trashed` result is omitted**, not reported
    as broken: "the viewer may not read it" and "the document is gone" are indistinguishable from
    that result set, and reporting the latter would leak the former's existence.
  - **A non-null `toPage` that matches no page at all is `broken`.** Normally a permanently-deleted
    target becomes `broken` through `toPage == null`, because the delete-family reconcile
    nulls the inbound cache. A row can still keep the id of a page that no longer exists when
    recording P's links raced the permanent delete of a target Q (P resolved Q's id, Q was deleted
    and its cleanup ran, then P's write put the id back), or when a delete reconcile failed every
    retry. `findDanglingTargets` reports those as `broken`, with the row's own `toPath` as `path`.
    Its existence check deliberately skips the viewer condition: a page the viewer cannot read still
    exists, so it stays omitted by the rule above instead of leaking as `broken`.
  - **"Anyone with the link" targets count as readable** (`addViewerCondition(user, userGroups, true)`),
    unlike `findBacklinks`' sources: the viewer holds the link — it is in the subject's body — and
    following it opens the page, so hiding its trashed state would only hide a fixable link.
  - **No `security:disableUserPages` condition, unlike `findBacklinks`.** Every reported target is
    trashed, so its path is `/trash/...`, and the setting (keyed on `isUserPage` of the current path)
    hides `/trash/user/...` nowhere in the app: the page view and the trash listing both show it.
    Filtering it here would make the report stricter than the page the link opens, and hide a link
    the editor could fix.
  - **Known gap — a target that is an empty page is never reported.** `PageQueryBuilder` excludes
    empty pages by default, so such a row is neither `trashed` nor `broken`. Accepted as rare: path
    resolution already skips empty pages, and pages never become empty in place
    (`createEmptyPage` makes a new document), which leaves only a permalink `/{id}` naming an empty
    page's id. If it shows up, the fix belongs in the resolver (`findPagesById` skipping empty
    pages, as `findPagesByPath` does), so the row caches `null` and reads `broken` with no change here.
  - A **self row** (`fromPage == toPage`'s page, cleared to `null` by `repointInboundLinks`) also
    reads as `broken` although its path resolves. It is transient and must **not** be reported — see
    the `repointInboundLinks` note under § PageLink model.

**Implementation Notes**
- Integration: register in `crowi` page-service setup; never edit `PageService`.
- Validation: handlers tolerate missing/empty bodies and already-deleted pages (idempotent).
- Extraction input: the service reads `configManager.getConfig('app:siteUrl')` and passes it into
  `extractInternalLinkPaths` (so absolute self-URLs resolve — 1.10/1.11); `extractInternalLinkPaths` stays
  config-free/pure.
- Self-link exclusion (1.6): extraction drops a **path** self-link (`toPath == normalizePath(page.path)`);
  a **permalink** self-link (`/{own _id}`) is dropped at sync by skipping any resolved row whose
  `toPage` equals `fromPage` — this also covers any alias that resolves back to the source.
- Resolved risk: `findByIdsAndViewer` / `addViewerCondition` apply only the grant condition and do
  **not** exclude trashed pages, so `findBacklinks` adds `addConditionToExcludeTrashed` explicitly
  (`status` published/null, excluding `deleted`) rather than relying on the viewer filter.

### API

#### getBacklinksHandlerFactory (routes/backlinks.ts)

**Contracts**: API [x]

##### API Contract
| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/_api/v3/page/backlinks` | query: `pageId` (MongoId) | `{ backlinks: IBacklink[], linkTargets: ILinkTarget[] \| null }` (`null` = forward-link lookup failed) | 400, 404, 500 (backlinks read or group lookup failed) |

- Middleware: `accessTokenParser([SCOPE.READ.FEATURES.PAGE])`, `loginRequired` (guest per ACL),
  `apiV3FormValidator`; `req.user` is the viewer. Resolves the viewer's groups once
  (`findUserGroupIdsForViewer`), gates on `isPageReadableByViewer` (subject page missing or not
  readable → 404 `notfound_or_forbidden`), then delegates to `PageLinkService.findBacklinks` and
  `PageLinkService.findForwardLinkHealth`.
- Response carries only filtered pages (no count derived from unfiltered set) → 2.2.
- **Forward-link health rides this endpoint rather than a second one.** It is keyed on the
  same `pageId`, has the same viewer and the same 404 semantics, and `BacklinksPanel` renders both
  sections at once — a separate route would mean a second round trip on every panel open, a second
  hook, and a second registration in `apiv3/index.js`, for no independent cacheability. The two
  reads are issued concurrently (`Promise.all`) so the added field costs no extra latency; each
  applies its own filter (sources for `backlinks`, targets for `linkTargets`).

### Client

#### useSWRxBacklinks (summary)
```typescript
// Resolves to the whole response, so the panel reads both sections from one fetch.
useSWRxBacklinks(pageId: string | null): SWRResponse<IBacklinkResponse, IErrorV3[]>;
```
- Key `['/page/backlinks', pageId, isGuestUser]`; fetch via `apiv3Get<IBacklinkResponse>(...)`.
  Key `null` when `pageId == null`. Errors are `IErrorV3[]`, not `Error` — `apiv3Request` rejects
  with the apiv3 error array.
- **Plain `useSWR`, not `useSWRImmutable`**: grants can change while `pageId` and the user stay the
  same, so a reopened panel must revalidate rather than serve a stale cache for the session.

#### BacklinksPanel / LinkTargetsSection / BacklinkListItem (summary)
- New tab in `PageAccessoriesModal`. `BacklinksPanel` renders the incoming list (empty state per
  1.7) and, below it, `LinkTargetsSection` — the "outgoing links needing attention" section built
  from forward-health (6.4).
- `linkTargets` has three meanings in the panel: a non-empty array renders the section; `[]` (the
  lookup succeeded, nothing wrong) renders nothing; `null` (the forward-link lookup failed) renders
  the `backlinks.link_status_unavailable` notice ("Couldn't check link status."), so a failed check
  is never mistaken for a healthy page. The key exists in all five locales. The empty-backlinks
  state is not an early return, because a page nothing links to can still link out to a trashed or
  broken target.
- `BacklinkListItem` is one `li.list-group-item` showing `PagePathLabel` (from `@growi/ui`) — the
  former path plus the bolded last segment, which is the title (the DTO carries no separate title;
  1.8). It links to `/{pageId}`; a broken row has no `pageId` and renders unlinked. Forward-health
  rows also carry a target-state badge (`trashed`/`broken`).
- **Decision — the Backlinks tab is unavailable through a share link** (`shareLinkId != null`). It is
  hidden in `PageAccessoriesModal` (`isLinkEnabled`) and the navbar menu item is disabled, because a
  share link grants one page, not the link graph around it. This is UI-only, not a security
  boundary: the endpoint serves guests and share-link visitors alike, filtered to readable sources.
  Keyed on `shareLinkId` because `isSharedUser` is never written (always `false`). Guests who reach
  the page normally keep the tab.

### Batch

> **Why the backfill is an online job, not a boot-time migration.** GROWI runs migrate-mongo
> migrations *synchronously at boot, before the app serves traffic* (`runMigration` in `docker/docker-entrypoint.ts`, called from its boot sequence).
> A data migration that parses every page body would therefore make the wiki **offline for the
> full backfill duration** — minutes on the wikis we know of (largest 45k pages, most under 3k),
> longer on very large self-hosted instances. So the heavy data part runs **online** as a throttled background job after boot.
> Nothing schema-related blocks boot either: the index migration that provisions the three
> `pagelinks` indexes (unique `fromPage_1_toPath_1`, `toPage_1`, `toPath_1`) builds them on a new,
> empty collection, which is effectively instant. Backlinks are simply incomplete
> for pre-existing pages until the job finishes (acceptable per 4.2, which only requires
> completeness *after* the process completes); newly edited pages index immediately via the event
> listener.

#### PageLinkBackfillCron

| Field | Detail |
|-------|--------|
| Intent | Online, administrator-started backfill of `PageLink` rows for pre-existing pages | 
| Requirements | 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 4.9, 4.11, 4.13, 4.14, 4.15 |

**Responsibilities & Constraints**
- Runs as a **self-paced loop**, not a chunk per cron tick. The `CronService` (node-cron) poll only
  starts it: each idle tick tries to claim the job (a start request, a run whose lease has expired,
  or a failed run whose retry is due) and, when it wins, runs the loop until the run completes,
  fails or is stopped. The poll runs only while a run is outstanding (see the Batch / Job
  Contract's Trigger). This departs from the page-bulk-export
  chunk-per-tick shape; the scaffolding it reuses is the `CronService` base and the
  marker→resume skeleton, with keyset batches in place of a long-lived cursor (see the Batch / Job
  Contract). Options compared are in research.md.
- **Throttle = a duty cycle over measured time, with rest proportional to work, per page.** Because
  the job shares the single JS thread, the time it holds the thread is the only lever on
  contention with live traffic. After each page the loop rests `restRatio × pageCycleMs`, where
  `pageCycleMs` is the whole page cycle (body read, parse, writes) and
  `restRatio = (100 − duty) / duty` — the same rule the live drain uses (B2.2, which charges its
  extraction time), so the duty is exact over the cycle by construction. A floor on the interval
  between pages (`backlinks:backfillMaxPagesPerSecond`, see the Delivery decision) additionally
  bounds the database operation rate. The duty is one operator-tunable value (default 25%; see the
  Delivery decision). The rest is also the yield, so there is no tick
  budget, no slice limit and no zero-length yield. The charged work is capped at the drain's
  `MAX_CHARGED_WORK_MS` (5000 ms), which bounds the charge, not the resulting rest, so the
  configured duty stays exact for every legitimate measurement. A timer's 1 ms floor makes the
  duty slightly under target on tiny pages, which is the gentle direction.
  The rest computation is shared with the live drain as one pure function (`restMsFor` in
  `duty-cycle-rest.ts`); the backfill then lengthens the rest to the page-rate floor when that is
  longer (`restAfterBackfillPageMs` in `backfill/pacing.ts`). The drain's loop and
  `handlePageUpsertById` are not reused, because the backfill resolves through the in-memory map.
  The charge is the time spent in a page's attempts, not the backoffs between retries.
  A page-denominated chunk was never a throttle: extraction cost spans ~700× across bodies.
- **Bounded continuous blocking = one page.** The loop never holds the thread longer than one
  page's parse, plus its writes' synchronous part. The test is event-loop delay (max / p99), not
  duty cycle.
- **Accepted cost to live requests (B3.4).** While the backfill runs, a request served by the
  instance running it waits for the synchronous part (the parse) of the page cycle in progress,
  if one is; the cycle's database awaits do not hold the thread.
  - At 25% duty about a quarter of arrivals land in a cycle. The wait is a few milliseconds for a
    typical page, about 50 ms for a 30 KB page, about 220 ms for a 200 KB text page, and up to the
    cap's stall (about 0.76 s at 160 KiB) for a table-dense page near the cap.
  - Measured over a 45k-page run, with the 256 KiB cap:
    - the median of a page read and of `findBacklinks` did not rise (it fell slightly, which points
      at a baseline measured without warm-up);
    - p95 rose from 7 to 32 ms for a page read and from 39 to 55 ms for `findBacklinks`;
    - p99 rose from 9 to 153 ms and from 50 to 186 ms;
    - the slowest read took about 1 s.
  - The p99 depends on how much of the run time near-cap pages take: a 10k-page run with the same
    20 such pages reached about 0.5 s (that run was also the heap-capped one).
  - Requests served by other instances are unaffected, and the backfill runs only after an admin
    starts it.
  - This is accepted rather than bounded by a latency target. A relative target such as "p99 at
    most 2× the baseline" is unreachable at any duty that finishes in hours: with a 9 ms baseline,
    under 1% of reads may wait over 9 ms, and the 45k run's cycles put that share at up to about 14% at
    25% duty. About 2% duty would meet it, which takes about 14 h for 45k pages.
  - The controls are when the admin starts it (quiet hours), the duty (fewer waits, longer run) and
    the cap (a shorter worst wait). Off-thread parsing is the fix that removes the cost; it stays
    deferred.
- **Single-page overshoot — bounded by a body-size cap, checked before parsing.** The per-page
  rest cannot interrupt a parse, so one large body stalls the thread for its whole parse time
  (measured on the B2.2 pipeline: ~88 ms at 32.6 KiB, ~1.1 s at 333 KiB — a single stall, however
  low the configured duty). The rest that follows a large page is harmless; the stall is the
  problem, and only a check made **before parsing** bounds it. Parse time is linear in size
  (≈1.5 ms/KiB for text, ≈2.5 ms/KiB for table-dense bodies, ≈0.4 ms/KiB for code and draw.io
  blocks; see research.md), so a size cap is that check. Measured through the whole page cycle,
  table-dense bodies near the cap cost 3.5–4.2 ms/KiB (B3.4). The linearity depends on
  `micromark-extension-gfm-table` ≥ 2.1.2, pinned by a workspace override; earlier versions are
  quadratic in table cells and a size cap would not bound them.
  - **The cap** is `backlinks:backfillMaxBodyKiB` (env `BACKLINKS_BACKFILL_MAX_BODY_KIB`),
    **default 160 KiB**. B3.4 measured the longest stall of table-dense bodies just under each cap:
    0.99–1.29 s at 256 KiB (six runs), 0.96 s at 192 KiB and 0.76 s at 160 KiB.
    - The longest stall runs 1.2–1.4× a page's mean cycle, and varies about ±13% between runs.
    - 160 KiB keeps a single stall under 1 s, about 25% below it on the measuring machine. Allowing
      for that run-to-run spread leaves roughly 10–15% for a slower host.
    - The size is measured in UTF-8 bytes of the stored body, so a body in a multi-byte script
      reaches the cap at fewer characters, which errs toward the shorter stall.
    - **The cost: a byte cap also skips long text.** Bytes are a proxy for parse time, and text
      costs about 3× less per KiB than table-dense bodies through the page cycle (about 1.1
      against 3.5–4.2 ms/KiB). So 160 KiB also skips text pages that would stall for only
      0.2–0.3 s, and those pages lose their outbound links until their next save or a run over
        skipped pages with the opt-in (4.14).
      - In B3.4's assumed body mix, that is the 1% "huge" class (about 195 KiB of text).
      - The real share is unknown: no real page-size data was available.
      - Each run counts its skipped pages and logs each one with its size, so the first real runs
        show the share. An operator can raise the cap.
      - If the share is meaningful, the follow-up is a cost estimate made before parsing from the
        body's table content, which skips only pages predicted to stall.
  - **A skipped page** is logged (page id, size, cap), counted in the run's `skippedPages`, and
    recorded as an `over_cap` entry in `skippedPageEntries`, so the gap is visible rather than
    silent and can be indexed later (see "Skipped pages and the run over them"). Its rows stay as
    they are until then, or until its next save.
  - **Not shared with the live listener.** The save-time listener parses a body because a user
    just saved it, one page per save, the same exposure the page's own rendering already has;
    skipping there would silently drop the links of a page someone is actively editing. The
    backfill instead walks every large page of the wiki unattended in one run, which is where a
    cap pays. The live listener therefore keeps parsing every body.
  - Off-thread parsing is the alternative and stays deferred.
- **Checkpoint cadence and lease** (`backfill/pacing.ts`; confirmed by B3.4, where the longest
  checkpoint gap was 12.2 s against the 60 s lease): the progress marker, the processed and skipped counts, and the lease renewal
  are saved every **100 pages or 10 s, whichever comes first**, checked between pages. 10 s keeps
  a Stop prompt (it takes effect at the next checkpoint) and redoes at most ~10 s of pages after a
  crash; 100 pages bounds the redo when pages are fast. The marker is advanced in memory only
  after a page's rows are written, and saved at the checkpoint, so a crash redoes at most one
  interval's pages, which the idempotent upsert makes safe.
  - **Lease length is derived, not configured**: between two checkpoints a healthy loop spends at
    most the interval T, one page including its retry backoffs, and one rest, so
    `leaseMs = T + longest rest + (attempts − 1) × backoff + margin`, where the longest rest is
    `max(5000 ms × restRatio, 1000 / backfillMaxPagesPerSecond)` and the margin (15 s) covers the
    attempts' own page cycles and the checkpoint write. At the defaults that is
    10 + 15 + 20 + 15 = **60 s**: long enough that a healthy loop never loses its claim between
    checkpoints, short enough that a dead owner's job is taken over within about the lease plus
    one idle tick (one minute), by any instance whose poll is running (see "Crash recovery via a
    lease"). A lower configured duty lengthens the lease with the rest.
- **Failing page**: an error on a page (body read, parse or write) is retried in place up to 5
  attempts with a 5 s backoff, the live drain's `MAX_UPSERT_ATTEMPTS` shape, enough to ride out a
  replica-set failover. Then the page is logged, counted in `skippedPages`, recorded as a `failed`
  entry in `skippedPageEntries`, and the walk moves on, so a page that keeps failing cannot stall
  it; a later run over skipped pages retries it, and so does its next save. If the database is
  down rather than the page bad, the next checkpoint write fails too, the run ends `failed`, and
  the pages skipped since the last saved marker are redone on retry (see "Failed run" below for
  when a retry happens). **Known gap:** a page that
  crashes the process, or stalls the thread past the lease, is retried by every owner that takes
  the job over, with no cross-instance detection of "no progress"; the cap above makes the stall
  case unlikely, and the crash case is not handled. The exception is a page the run over skipped
  pages parses with no cap: its entry is recorded again right before its parse, so an owner that
  takes the job over skips it (see "Skipped pages and the run over them").
- **No overlapping loops.** node-cron 3.0.3 does not await the tick callback and has no no-overlap
  option, so an idle tick that falls due while the loop is running would start a second loop on
  the same progress marker. An **in-process `isRunning` flag**, set when the loop starts and reset
  in `finally`, makes that tick return immediately. A claim asked for by the admin endpoints
  (see the Trigger) goes through the same flag, but must not be lost to it: a claim requested
  while a tick is in flight makes that tick try the claim again instead of stopping the poll, so a
  request written just before an in-flight tick decides to stop is still claimed in this process.
- **Resumable**: a `PageLinkBackfillJob` document stores a progress marker —
  the **last `_id` processed, walking pages in `_id` order** — so a restart continues
  rather than restarting (4.3). The marker resets at the start of each run.
  The marker is saved at a checkpoint, and only up to a page whose page-link writes are done:
  delivery is at-least-once, a crash redoes at most one checkpoint interval, and the idempotent
  upsert on `{fromPage,toPath}` makes that safe. Saving it ahead of the writes would silently skip
  pages after a crash.
- **One run at a time + multi-instance safe**: the job document carries an **atomic claim**
  (`findOneAndUpdate`) so only one instance in a multi-container deployment runs it, and a start
  request that arrives while a run is active is rejected. (GROWI has no distributed lock; this Mongo claim is the minimal
  hardening over the bulk-export pattern, which has a known race window.) The claim is **per job**
  (one control document), not per checkpoint or per page, and it does not replace the in-process
  overlap flag.
- **Crash recovery via a lease**: a claim held by a dead owner would otherwise block the job
  forever. The claim carries `leaseExpiresAt`, **renewed at every checkpoint**, and the claim filter also
  matches a `running` document whose lease has expired (or that nobody holds), so another instance
  takes over and resumes from the progress marker. It matches a `failed` document only once its
  `retryAt` has passed (see "Failed run"). The filter never matches `idle`, `stopped` or `complete`,
  nor a `failed` document with no retry due, so an admin's cancel or Stop that lands after the
  caller's read is not overridden.
  - **Only an instance whose poll is running takes over.** A poll runs on every instance that
    booted while a run was outstanding, and on the instance that received the admin's Start or
    Resume (see the Trigger). A rolling deploy or a restart during a run is therefore covered: the
    new process boots with the run outstanding and schedules its poll. **Accepted gap:** if the
    owner disappears without a restart (for example on scale-in) and no other instance has a
    poll, the job stays `running` until some instance restarts; the admin can end it sooner with
    Stop, which sets `stopped` directly on an expired lease, then Resume (research.md). A
    `requested` job is left the same way if the instance that received the Start disappears before
    its claim; Stop cancels it and a new Start is claimed at once.
- **Write ordering vs. the live listener — the narrow window is accepted.** The backfill reads a
  page body and writes its rows a moment later, and the save-time listener may rewrite the same
  page's rows in between, on this or another instance. A stale backfill write can then land after
  a fresh live one; and because `replaceOutboundLinks` is two commands (upsert, then prune), two
  replaces of one page that interleave can leave only the rows both sets share — rows matching
  neither version. Either way the page's rows are wrong only until its next save. A read before
  writing (compare `updatedAt` or the revision) would narrow but not close the window, at the cost
  of a round trip per page, so it is not added. The same holds for the path map below: a page
  created during a run is not in the run's snapshot, so a link to it written by the backfill reads
  `broken` until the linking page is saved again.
- **In-memory resolution** (`backfill/link-resolver.ts`): one lightweight projection query over
  every page (`_id`, `path`, `isEmpty`), loaded at the start of each claimed run, builds `{path →
  _id}` and resolves extracted links by hash lookup — **never** the live `resolveToPageIds` per
  page. The path map holds non-empty pages, trashed ones included, matching the live path lookup.
  Redirect-following is skipped during backfill. For a **permalink** `toPath` (`isPermalink`),
  resolution is an **existence check** against the set of all known page ids, empty pages
  included (the live permalink lookup does not filter them either): present → that id; absent →
  `null` (broken). The id is the target, so the path map is not consulted for permalinks. Rows are
  written through `syncOutboundLinks`, which drops self-links, as the live path does.
  - **Memory is negligible (B3.4).** The resolver retains about 18 MiB at 45k pages (about
    430 B/page with 31-character paths, heap plus external) and loads in about 150 ms. Longer real
    paths and empty or trashed pages scale it linearly. The process heap peaked at 1.1 GiB during an
    uncapped run, but that was uncollected garbage from parsing large bodies. Under the heap a 1 GiB
    container gets (`--max-heap-size=614`), the heap levelled at about 375 MiB, with no
    out-of-memory error, and the page cycles stayed within about 5% of the uncapped run's. Only a
  10k-page run was made under the cap. So the in-memory resolution stays.

**Contracts**: Batch [x] / State [x]

##### Batch / Job Contract
- Trigger: an administrator's start request on the job document (see the Delivery decision). The
  poll runs **only while a run is outstanding**, so an app whose admin never starts a backfill, or
  whose backfill has ended, polls nothing. A run is outstanding when the job document's `status`
  is `requested` or `running`, or `failed` with `retryAt` set (a retry is due, see "Failed run").
  One predicate defines this, and both the boot gate and the tick's self-stop read it.
  - **At boot**, after the boot upsert, `PageLinkService` schedules the poll only when a run is
    outstanding. With `idle`, `stopped`, `complete`, or `failed` with no retry due, nothing is
    scheduled. Boot does not claim or run anything itself: the poll's first tick does, so boot
    never waits on a run.
  - **From the admin endpoints**: after Start or Resume writes `requested`, the endpoint calls
    `PageLinkService`, which starts the poll in this process if it is not running and asks for one
    claim right away without waiting for the run, so the run starts at once rather than on the
    next tick. The endpoint responds without waiting for the run.
  - **Self-stop**: a tick that does not win the claim reads the job document and stops the poll
    unless a run is outstanding; a missing document stops it too. In the process that ran the
    job, the poll therefore stops itself on the first tick after the run ends `complete` (or
    `stopped`, or `failed` with no retry due). An instance that did not run the job stops the
    same way once the owner settles it.
  - The poll ticks every minute; each tick is one `findAndModify` on the job document by primary
    key, plus one read when it does not win the claim.
- Input: keyset batches of 100 pages (`Page.find({ ...range filter, _id: { $gt: marker } })
  .sort({ _id: 1 }).limit(100)`), restricted to the run's `updatedAt` range and starting after the
  progress marker; body via the page's revision. A run over skipped pages uses its work set's ids
  (`_id: { $in }`) in place of the `updatedAt` range, with the same marker and order. Batches are re-queried rather than read from one
  long-lived cursor, because the rests between pages could outlast the server's idle cursor
  timeout; resuming after the marker then needs nothing extra. The loop walks each batch page by
  page and rests after each page; there is no per-tick chunk.
- Per page: `extractInternalLinkPaths(body, page.path, siteUrl)` → resolve each path via the in-memory
  map (or, for a permalink path, via the id-existence set) → that page's upserts. **`pagelinks` is a
  Prisma-only collection with no mongoose model, so there is no `Model.bulkWrite`**: a page's write
  is a `replaceOutboundLinks` call (through `syncOutboundLinks`), one per page.
- **Batched I/O: not adopted (B3.4).** Each page costs its own body read and its own writes, about
  3 commands per page, so the page-rate floor bounds an app at about 60 commands/s. A 45k-page run
  averaged 35. Grouping the reads and writes would cut commands and round trips, but not the
  documents read or written, nor the oplog volume (about 2.4 KB/page). The floor already bounds
  the command rate, so the extra shape buys nothing a limit does not already give. Revisit if the
  shared cluster's command rate, rather than its document or oplog volume, becomes the constraint.
  If adopted, batching combines with the per-page rest: group the I/O, and still rest after each
  page's parse.
- Idempotency: unique `{fromPage,toPath}` + upsert; safe to re-run and to resume mid-run (4.3).
- Progress/observability: emit `{ status, processed, runTotal, skippedPages }` as
  `SocketEventName.BacklinksBackfillProgress` over the existing admin Socket.IO channel (as the
  Elasticsearch reindex does), when a run starts or resumes, at each checkpoint and when it ends
  stopped or complete. The `complete` event also carries `{ coverage, coveredSince, completedAt }`
  from the document its write returned: status and coverage are written together, and a client that
  got only the status would show a finished first run as "not built" until its next GET. The page
  counts still come only from GET; until then the client drops a not-included count read for
  another `coveredSince`, and counts the run's skipped pages as not indexed. An emit before the
  HTTP server attaches is dropped, not an error.
- **Fenced writes.** Every write the running loop makes to the job document (the first-claim
  write, each checkpoint, and the stopped / complete / failed endings) is one `findAndModify`
  whose filter requires `claimedBy` to be this run's owner token and `status: running`. A write
  that matches nothing is a refusal, not an error: the loop stops and writes nothing more (it
  only calls the boot upsert, which changes nothing on an existing document and recreates a
  deleted one). Only an unconfirmed write (`writeErrors` / `writeConcernError`) throws. The owner
  token is minted per claim (host, pid and a UUID), so a stalled loop and its successor in the
  same process cannot both pass the fence. An expired lease alone does not refuse the holder's
  own checkpoint — only another claim or a status change does — so an admin's direct `stopped`
  on an expired lease shuts a late writer out. The checkpoint returns the written document, and
  the loop reads `stopRequested` from it, so there is no read-then-write gap.

**Delivery decision: throttled, started by an administrator from the admin settings, with the scope chosen at start.**
- **Started by an administrator, on-prem and GROWI.cloud alike.** The admin settings offer a start
  control with a scope: all pages, the newest N pages (`maxPages`), or the pages edited after a
  given date (`since`). Nothing starts on its own: an upgrade has never run a heavy job and admins do
  not expect one, so a wiki reads "not started" until someone starts it. There are no start-flag,
  start-window or scope-limit environment variables. The control is the same on GROWI.cloud (below).
- **Start request.** The start endpoint (apiv3, `loginRequired` + `adminRequired`) writes the request
  to the job document (`requestedScope`, `requestedAt`, status `requested`), then makes sure the
  poll runs in its own process and asks for one claim right away (see the Trigger); it does not
  wait for the run. The claim is atomic, the same path as resume after a crash or a lapsed lease.
  The endpoint rejects a request while a run is active (`requested`, `running` with a live lease,
  or `failed` with a retry due), a date scope when coverage is already `all`, and a `skipped`
  scope when no entry is recorded, and validates the scope (N a
  positive integer, the date not in the future). If the job document is missing, the endpoints
  recreate it through the boot upsert before reading or writing (see "If the document goes
  missing").
- **A scope resolves to one cutoff per run.** At the run's first claim the scope becomes `runCutoff`
  (a date; none for all pages) and is stored on the job document, so it does not float across
  restarts. `since` is that date; `maxPages` is the `updatedAt` of the Nth newest page, read from the
  `updatedAt` index. Pages can tie on `updatedAt`, so a `maxPages` run covers N pages or slightly
  more. N counts from the newest page of the whole wiki, not from the edge of an earlier run; the
  admin form says so under the field, since "the next N" is the natural reading.
  When the wiki has fewer than N pages of the kind the walk scans, the scope is every page: the
  run has no lower bound and ends with coverage `all`.
- **First claim of a run.** The loop treats a claimed job whose `runTotal` is null as a new run:
  it resolves the cutoff, counts `runTotal`, and in one fenced write stores both and resets the
  marker, `processed` and `skippedPages`. A run over skipped pages resolves no cutoff; it fixes
  its work set instead (see "Skipped pages and the run over them"). A job with `runTotal` set is a resume (after Resume, a
  crash, a lapsed lease or a failure) and continues from the marker. So a new start (B3.6) must
  clear `runCutoff`, `runTotal`, the marker and the counts along with writing the request;
  Resume keeps them.
- **Coverage is recorded as a cutoff, not as progress.** The job document carries `coverage`
  (`none` / `partial` / `all`) and, when partial, `coveredSince`: every page with
  `updatedAt >= coveredSince` has been backfilled. A run walks only the uncovered gap, the pages with
  `runCutoff <= updatedAt < coveredSince` (no lower bound when the scope is all, no upper bound when
  coverage is `none`). When its cursor is exhausted the run sets `coveredSince = min(coveredSince,
  runCutoff)`, and a run with no lower bound sets `coverage = all`. That is how the last of several
  partial runs knows the wiki is complete: no detection of "the oldest page" is needed. A scope the
  document already covers finishes at once and changes nothing. Pages edited after a run are indexed
  by the live listener, so skipping the covered range is safe. `coveredSince` moves only when a run
  completes, because the walk is in `_id` order and a stopped or crashed run leaves no clean cutoff;
  it resumes from its marker instead. The range from a scope and the coverage after a run are pure
  functions (`backfill/range.ts`), tested as tables.
- **Progress marker vs. coverage.** The marker (last `_id` processed in the run) says where
  the active run is, resets at the start of each run, and means nothing once the run ends.
  Coverage says what is finished and persists between runs. The marker is an `_id` position and cannot
  define an `updatedAt` range, so it cannot stand in for coverage.
- **Skipped pages and the run over them (4.11–4.15).** A page a run skips stays inside the
  coverage boundary, so no date scope reaches it again. The job document therefore records it, and
  a separate scope walks the recorded pages.
  - **Record.** `skippedPageEntries: { pageId, revisionId, reason, skippedAt }[]`, where
    `revisionId` is the page's revision when it was skipped and `reason` is `over_cap` (the body
    is over the cap) or `failed` (every attempt failed). One entry per page: a later skip of the
    same page replaces it. A job document written before this field existed has no array; a
    missing array reads as empty everywhere, and the checkpoint's merge treats it so (in an
    update pipeline, `$filter` over a missing field yields null, so the merge starts from `[]`).
  - **Only the running loop writes the entries**, in the same fenced write as the checkpoint and
    the endings: it adds the pages skipped since the last checkpoint and removes the entries of
    the pages it indexed or found done (below), merged by `pageId` in one update. Start, Stop and
    Resume never touch the entries, so they survive every later run (unlike `skippedPages`, which
    a new run resets), and the save and delete paths are not changed. So done entries leave
    only at the first claim of a run over skipped pages; the admin settings offer that run while
    any entry is recorded, done or not (once every entry is done, only where no run can be resumed:
    it is a new run and would discard the resumable one), so the admin GET does not read done entries forever with
    no way to remove them. One run at a time is the
    only writer, so there is no concurrent writer to lose an update to. The boot upsert inserts
    an empty array. An entry is about 97 bytes of BSON (its field names, two ObjectIds, the reason
    and a date, with the array index key), so the 16 MiB document holds about 170k of them, far
    above any expected count at the default cap; no cap is added.
  - **Done rule, applied wherever the entries are read** (the admin GET's count and the first
    claim of a run over skipped pages): an entry is done when its page no longer exists, no longer
    matches `BACKFILL_PAGE_CONDITION` (trashed or empty), or has a `revision` other than the
    entry's `revisionId`. The last case is a page whose body was saved after it was skipped, which
    the live listener indexed with no cap. The revision, not `updatedAt`, decides it: a rename
    with `updateMetadata` bumps `updatedAt` and re-indexes nothing, and a revision id does not
    depend on instance clocks agreeing. It is a pure function (`backfill/skipped-pages.ts`) over
    the entries and one projection query of their pages
    (`backfill/walkable-page-revisions.ts`), which applies `BACKFILL_PAGE_CONDITION` in its filter
    and reads `_id` and `revision`: a page it does not return is gone, trashed or empty.
    Accepted: a page whose live indexing also failed after that save counts as done too, and waits
    for its next save, as any page the live path fails on already does (research.md).
  - **The scope** is `{ kind: 'skipped', ignoreSizeCap }`, a fourth variant of the start request,
    stored in `requestedScope` and kept by Resume. `ignoreSizeCap` exists only on this variant, so
    no date scope can ask to ignore the cap.
  - **Work set, fixed at the first claim** like `runCutoff`, so a resume or retry walks the same
    pages: the first claim drops the done entries, then stores `skippedRunStartedAt` (the claim
    time) and, when `ignoreSizeCap` is set, `skippedRunOverCapUntil` (the `skippedAt` of the 100th
    oldest `over_cap` entry, or of the newest when there are fewer). The work set is every
    `failed` entry with `skippedAt < skippedRunStartedAt`, plus, with `ignoreSizeCap`, the
    `over_cap` entries with `skippedAt <= skippedRunOverCapUntil`; `runTotal` is its size. A page
    the run skips again gets a new `skippedAt`, so it leaves the work set and a resume does not
    retry it a second time. Without `ignoreSizeCap` the `over_cap` entries are not in the set and
    stay recorded.
  - **Walk.** The usual keyset batches over the work set's ids, in `_id` order after the marker,
    with the usual pacing, checkpoints, claim and lease, Stop, Resume and retries. Per page, an
    entry found done (its body was saved since the first claim) is removed without parsing. With
    `ignoreSizeCap` the run indexes `over_cap` pages with no cap. Each can stall the thread for its
    whole parse (about 3.5–4.2 ms/KiB for table-dense bodies, so about 2.2–2.7 s at 640 KiB), and
    its heap peaks at about 0.6–0.7 MB per KiB of a table-dense body, so on a small heap the parse
    can take the process down (research.md). The limit of 100 bounds how many such parses one run
    makes, not how long or how large each is. So each such page is tried once, and the walk writes
    a checkpoint right before its parse that records its entry again: the new `skippedAt` takes it
    out of the work set, so an owner that takes the run over after a crash skips the page instead
    of parsing it again, and the page stays recorded as `over_cap`. A checkpoint right after the
    parse saves its outcome, so an interruption later in the walk does not leave an indexed page
    recorded. Before the write that records the page, a plain checkpoint acts on a pending Stop,
    one left from before a takeover included, so a Stop never waits for an uncapped parse, and the
    resume still walks the page. A failed checkpoint after the parse, or a parse that outlasts the
    lease, leaves an indexed page recorded as `over_cap`, to be parsed again by a later opted-in
    run. The page a crash happened on is counted in neither `processed` nor `skippedPages`.
  - **Endings.** A run over skipped pages never changes `coverage`, `coveredSince` or
    `completedAt`; `coverageAfterRun` does not apply to it.
- **Counts shown to the admin.** While a run is active: processed pages
  of `runTotal`, the number of pages in the run's range, counted once at the first claim and stored
  on the job document so it does not move under the progress bar. The walk applies the range filter
  as it reaches each batch, so `processed` can end above `runTotal` (a page created or edited into the
  range during the run is walked but was not counted) or below it (a counted page trashed or edited
  out of the range is not walked). The display absorbs both rather than the walk: the percent is
  `floor(processed / runTotal × 100)` capped at 99 (0 while `runTotal` is 0) until the status is
  `complete`, and 100 only then; the count reads `min(processed, runTotal)` of `runTotal`; and
  `skippedPages` is shown as its own count, never folded into the percent, so a finished run never
  reads as unfinished. A completed run with `runTotal` 0 (a scope already covered, or a run that only
  clears done entries) shows no progress, nor does a run over skipped pages that completes at
  `coverage: none`, where 100% would contradict the "not built" line. Whenever an entry is recorded and not done: the number of pages not
  indexed, and of those the `over_cap` ones (which decides whether the opt-in is offered), counted
  by the done rule when the state is read, only while `skippedPageEntries` is not empty. Like the
  not-included count, only GET computes them; Start, Stop and Resume answer without them, and the
  admin settings keep the last counts read until the next GET. After a partial run: the number of
  pages not included, which is the count of pages with `updatedAt < coveredSince`, so the line can
  say "about N older pages are not included". It is **computed when the state is read, not
  stored**, because pages are created and edited all the time and a stored figure would go stale.
  It is counted only while coverage is `partial` (null otherwise), the one state that shows it, so
  the query always has the `updatedAt < coveredSince` bound the `updatedAt` index can narrow; the
  trashed and empty filters cannot (they are `$ne`). No wiki-wide total is counted: no state shows
  one, and with no `updatedAt` bound it would scan every page on every read. Only GET returns the
  count. Start, Stop and Resume answer with the job document their own write returned, without
  it: a count that failed or timed out after the write would turn a request that already took
  effect (and was audited, and claimed) into a 500, and the admin's retry would then be refused
  with 409. It is approximate and worded that way ("about"): pages edited after a run move out of the
  uncovered range, and a percent after a partial run can drift. **Which pages count:** the walk
  scans pages that are neither trashed (`status` not `deleted`) nor empty (`isEmpty` not true),
  matched null-safely for legacy documents. A trashed source is not indexed by the live drain
  either, and an empty page has no body. The filter is `BACKFILL_PAGE_CONDITION` in
  `backfill/range.ts`, used by the walk, `runTotal`, the `maxPages` cutoff and this count, so a
  page the backfill skips can never sit in "not included" forever.
- **Admin settings (what the admin sees).** One state at a time, read from the job document:

  | Job document | Shown | Controls |
  |---|---|---|
  | `coverage: none`, idle | "Backlinks have not been built for existing pages" | scope picker + Start |
  | `requested` / `running` | processed of `runTotal` pages (count and percent, capped as in "Counts shown to the admin"), over the admin Socket.IO channel | Stop; Start disabled |
  | `running` with `stopRequested` | "Stopping…" | none |
  | `failed`, retry due (`retryAt` set) | the last error, and when it retries (`retryAt`, retry `failedAttempts` of 3) | Stop, or Resume to retry now; Start disabled |
  | `failed`, no retry due | the last error; it is not retried | Resume, or a new scope + Start |
  | `stopped` | where it stopped (processed of `runTotal`) | Resume, or a new scope + Start |
  | `coverage: partial`, idle | "Some pages do not have backlinks yet", then a "Built" line ("Pages edited since `<coveredSince>`") and a "Not built" line ("About N pages edited before then"): each label names its row, and the row says what the date or count means | scope picker + Start |
  | `coverage: all`, no entry not done | "Backlinks are indexed for all pages (completed `<completedAt>`)" | none |
  | `coverage: none`, `partial` or `all` above, idle, with entries recorded, every one done | its line as above | its controls as above, plus "Clear the records of skipped pages indexed since": a Start for skipped pages without the opt-in, whose first claim drops the done entries and which then completes with nothing to parse |
  | any rest state above with entries not done | its line as above, except at `coverage: all`, where the "all pages" line is replaced by "completed `<completedAt>`" without claiming every page; plus "N pages are not indexed" | its controls as above (none at `all`), plus Start for skipped pages, with the opt-in "also index pages over the size limit (at most 100 per run)" offered only while an `over_cap` entry is not done, and its help text that the server may pause for a few seconds per large page, and may restart where its memory is small, best run at a quiet time, and that pages over the size limit stay unindexed without it |

  Beside Resume (`stopped`, or `failed` with no retry due) the clear control is not offered: it reads
  as housekeeping, but as a new run it would discard the position Resume continues from. It shows
  again once that run completes or is replaced.

  The "N pages are not indexed" line also shows while a run is active or waits to retry (4.12 has no
  condition on the run); only the controls for skipped pages wait for rest. A run over skipped pages
  can be active, stopped or failed at `coverage: all`: the scope picker is then hidden in every row,
  since only skipped pages may be run there (4.8).

  The line stays after completion instead of hiding the whole section, so an admin who comes back can
  tell "finished" from "feature missing". The server enforces the same rules (the start endpoint
  rejects while a run is active, a date scope when coverage is `all`, and a `skipped` scope when
  no entry is recorded); hiding the control is a convenience, not the check.
- **Stop and resume.** Stop is an admin-owned `stopRequested` flag on the job document.
  - A request not yet claimed (`requested`) is cancelled, with coverage unchanged. A new run's
    request (`requestType` `start`) is cleared and the document returns to rest. A resumed run's request
    returns to `stopped` with its scope, range, marker and counts, so it can still be resumed; this
    holds for a resumed `failed` run too, since the admin halted it.
  - For a `running` run the endpoint sets `stopRequested`. The loop checks it at each checkpoint,
    saves the marker and counts, releases its claim, sets `stopped`, clears the flag and exits, so
    Resume does not wait for the lease to expire. The stop takes effect at the next checkpoint plus
    at most one rest (about 15 s at 25% duty), which is why the UI shows "Stopping…" until the
    status changes. If the run's lease has already expired (a dead owner), the endpoint sets
    `stopped` directly, since no loop will see the flag.
  - A `failed` job with a retry due holds no claim, so Stop sets `stopped` directly and clears
    `retryAt` and `failedAttempts`; the marker stays, so Resume continues from it.
  - A stale `stopRequested` never reaches the next run: the `stopped` and `complete` endings clear
    it, and so do the start and resume requests and a claim from `requested`, so a Stop clicked as
    a run finishes cannot stop the next one at once. A take-over of a `running` job keeps the flag, so a live Stop
    still takes effect at the next owner's checkpoint. A run that fails while a Stop is pending is
    not retried (the `failed` ending leaves `retryAt` null), so the Stop holds; that ending keeps the
    flag, and only the `stopped` and `complete` endings, which settle the run, clear it.
  - Resume (`POST resume`, valid in `stopped` and `failed`) sets `requested`
    and keeps `requestedScope`, `runCutoff` and the marker, so the run continues over the same range
    and redoes at most one checkpoint interval (idempotent upserts), the same path as crash
    recovery. It resets `failedAttempts` and `retryAt` and clears `lastError`, so a resumed run gets
    its retries again and the error shown is always the current run's. A new start with a scope
    resets the marker and the retry fields instead. Neither a `stopped`
    document nor a `failed` one with no retry due is picked up by the poll.
  - Stopping never changes coverage: `coveredSince` moves only on completion.
- **Audit log.** Start, Stop and Resume each record an admin audit `Activity` for the admin who
  made the request: `ADMIN_BACKLINKS_BACKFILL_START`, `_STOP` and `_RESUME`, in the large action
  group like `ADMIN_SEARCH_INDICES_REBUILD`. The routes follow
  `apps/app/.claude/rules/activity-recording.md`: `addActivity` runs after the auth chain, and the
  action is emitted after the write succeeds and before the response. A refused or invalid
  request (a 409 or 400) is therefore recorded as an unsettled attempt. Reading the state records
  nothing. The row does not carry the scope, as the search-index rebuild's carries no detail.
- **GROWI.cloud: the same control as on-prem, bounded by the per-app limits only.** GROWI.cloud apps
  share a MongoDB, and a duty cycle bounds one app's busy share, not the total: many customer admins
  starting a full backfill at about the same time would load the shared cluster at (apps × duty).
  The start control is shown on cloud exactly as on-prem, with no cloud-specific scope bound, start
  window or infra-driven start. The load is bounded by each app's own limits (below). Nothing in
  the job depends on this choice: the request and the scope live in the same document either way.
  - **Per-app load, measured by B3.4.** An app runs at most about 60 commands/s (about 35 on
    typical pages) and writes about 2.4 KB of oplog per page (about 30 KB/s), for about 1.5 min
    per 1,000 pages. That is about 4–5 min for most wikis (under 3k pages), about 30 min at 20k
    and about 65 min at 45k.
  - **Overlap on the shared cluster (estimate).** N backfills running at once cost about N × those
    rates. Average concurrency is `apps × average duration ÷ window`.
    - The assumptions are 295 active apps and an average run of about 10 min, since most wikis are
      under 3k pages and a few are 8k–45k.
    - If every admin started within one day, that averages about 2 at once; within one week, about
      0.3. Random clumping puts the peak above the average, and nothing caps N.
    - For scale, 5 overlapping runs cost at most about 300 commands/s and 150 KB/s of oplog.
    - The cluster's headroom was not measured. Replication delay was not measured either, because
      the devcontainer's replica set is a single node.
- **Latency backoff in the app: not added (B3.4).** The fixed limits suffice per app, and a slower
  database never raises an app's demand.
  - The charged time is the whole page cycle, database round trips included. The batch read and
    the checkpoint writes are not charged.
  - Below a 12.5 ms cycle the floor holds the interval at 50 ms whatever the database's speed, so
    the rate stays at 20 pages/s. That is the regime of small pages, which sits at the 60
    commands/s ceiling.
  - Above 12.5 ms the duty takes over, and slower round trips lengthen the rest in proportion: 3×
    the cycle at 25% duty.
  - A separate latency signal would add a backoff only in the floor regime. Revisit only with
    evidence of cluster-wide pressure while many backfills overlap.
- **Per-app load bound.** The duty cycle alone does not bound DB access, because the rest was set
  from parse time only and the body read and page-link writes were not counted. Three limits apply
  to a page cycle:
  - **The charged time is the whole page cycle** (body read + parse + writes), not the parse alone,
    so small pages, where DB round trips dominate, are paced by their real cost. The cap on the
    charge stays.
  - **A floor on the interval between pages**, `backlinks:backfillMaxPagesPerSecond`, bounds the
    per-app DB operation rate directly, whatever the parse time (a 1.3 ms page would otherwise be
    processed 100+ times a second). **Default 20 pages/s** (env
    `BACKLINKS_BACKFILL_MAX_PAGES_PER_SECOND`, a positive integer), confirmed by B3.4.
    - A page costs about three commands (body read, upsert, prune): 3.06/page measured. This bounds
      one app at about 60 commands/s on a shared cluster.
    - On typical pages the duty binds before the floor: 11.5 pages/s, 65 min for 45k pages
      (measured with the 256 KiB cap; at 160 KiB the same mix skips its 1% huge class and takes
      about 58 min). On tiny pages the floor binds: 16.7 pages/s.
    - A faster run costs other bounds. A higher floor raises the database rate. A higher duty
      raises the live-request tail: at full speed, page-read p99 rose to 0.9 s.
  - **The duty** (below), unchanged.
  - **Batched I/O**: not adopted; see the Batch / Job Contract.
- **Duty**: the loop runs at `backlinks:backfillDutyCyclePercent` (env
  `BACKLINKS_BACKFILL_DUTY_CYCLE_PERCENT`, default 25, kept by B3.4), operator-tunable so cloud can change it
  without a release. It is separate from `backlinks:dutyCyclePercent`, which paces the live
  listener's queue. The three backfill values are validated like the live queue's (an unusable
  value falls back, with a warning, to its default).
- **The job document is both the control and the status surface.** The app upserts it at boot
  (`$setOnInsert`: idle, `coverage: none`); the admin endpoints write the request (`requestedScope`,
  `requestedAt`, `requestType`, `stopRequested`) and `status`; the job writes everything else (`runCutoff`,
  `coverage`, `coveredSince`, progress marker, `processed`, `skippedPages`, `runTotal`,
  `skippedPageEntries`, `skippedRunStartedAt`, `skippedRunOverCapUntil`,
  claim/lease, `completedAt`, `lastError`, `failedAttempts`, `retryAt`). Besides the request, the
  endpoints only ever reset job-written fields: Start clears the previous run (`runCutoff`,
  `runTotal`, the skipped-run fields, the marker and counts, `lastError`, the retry fields, but
  never `skippedPageEntries`) and releases any claim; Resume
  resets the retry fields and clears `lastError`; Stop releases an expired or retry-waiting run's
  claim and retry fields. It is a document and not a config key because completion
  is state the job writes, not a setting an operator edits, and a copy in config could disagree
  with it. The tick reads the document directly from the database, not through
  `configManager`. `complete` is not terminal: the document returns to rest after a run, and a new
  run may start while coverage is not `all`. A completed run clears `lastError`.
- **Failed run: retried three times with a growing delay, then left for the admin.** A page-level failure
  is already absorbed by the failing-page policy, so a run that ends `failed` met a systemic fault
  (the database down, or a bug), and each retry rebuilds the in-memory path map. So the failure
  write records `lastError`, releases the claim, increments `failedAttempts`, and sets `retryAt`
  on the database clock: **5 minutes** after the first failure, **15 minutes** after the second,
  **30 minutes** after the third, and null after the fourth in a row (see below), which leaves the job `failed` until the admin
  resumes it. A run that fails while a Stop is pending gets no retry either (see "Stop and
  resume").
  - The poll does the retry: a tick claims a `failed` job once its `retryAt` has passed, and
    resumes from the saved marker. There is no in-process timer, so any instance whose poll is
    running takes the retry over, including when the instance that failed dies while waiting, and
    a restart does not reset the count. Polls keep ticking while a retry is due (a run is still
    outstanding, see the Trigger) and stop once `retryAt` is null.
  - The count is of failures **in a row with no progress between them**: the first checkpoint a
    claimed run saves resets `failedAttempts` to 0 in the same fenced write, so a retry that gets
    going and fails again much later starts over at the first retry. A fault that always strikes
    at the same point never reaches a new checkpoint, so it still hits the cap. Start, Resume, and
    the `complete` and `stopped` endings reset `failedAttempts` and `retryAt` too. A claim of a
    `failed` job clears `retryAt`.
  - Accepted: a fault that strikes just after every checkpoint never reaches the cap. Each retry
    still saves progress, so the run moves toward its end rather than retrying forever, though
    each retry rebuilds the path map.
  - The schedule is a list of delays, `BACKFILL_RETRY_DELAYS_MS` in
    `interfaces/page-link-backfill.ts` (shared because the admin settings show the cap), whose
    length is the cap. The failure write takes it as a parameter and picks the delay on the
    database, from the stored count in the same write, so the count and the retry time cannot
    disagree.
- **If the document goes missing**, the boot upsert recreates it as `coverage: none`: the admin
  settings read "not started", and a run redoes work already in `pagelinks`, which the idempotent
  upsert makes harmless. A run that finds its document gone at a checkpoint (its fenced write is
  refused) stops and recreates it, through the boot upsert, instead of continuing. The admin
  endpoints also run the boot upsert before they read or write, so a document deleted while the
  server is up reads "not started" and a Start works; since the endpoint starts the poll itself,
  the request is claimed whether or not a poll was scheduled at boot. A tick that finds the
  document missing stops the poll, as at rest. The rows in `pagelinks` stay valid either way.
- The backlinks panel shows an "index still building / partial" state whenever coverage is not `all`,
  so a gated or in-progress backfill is a visible gap and not a silent one; for a partial index it
  says that pages not edited since `coveredSince` are not included (4.4). The coverage summary rides
  on `GET /page/backlinks` as `indexState: { coverage, coveredSince } | null`, not on the admin
  endpoint, which is admin-only: one read of the job document's two coverage fields, with no page
  query and no boot upsert, and `null` when that read fails (the panel then shows no notice). A
  date-scope run is never outstanding at coverage `all`, so "coverage is not `all`" covers those.
  - Skipped pages are not reported in the panel, and neither is a run over them, which can be
    outstanding at `all`. Their count is the admin's (4.12): a reader can neither act on a wiki-wide
    number nor tell whether this page is affected, and only the admin can run over them (research.md,
    "The panel does not report skipped pages").

## Data Models

### Logical Data Model
- `PageLink (fromPage → Page._id)` and `(toPage → Page._id | null)`; `toPath: string`.
- Cardinality: one page has many outbound rows; a target has many inbound rows.
- Referential integrity: `fromPage` always references a live page (rows removed when source is
  permanently deleted); `toPage` is a best-effort cache reconciled on lifecycle events and read
  resolution. `toPath` has no FK and is never rewritten on rename (stays faithful to the body).
  For permalink rows, `toPath` is `/{pageId}` and the `toPage` cache is permanent (the id is stable
  across rename/move/restore), so they satisfy 5.4 with no reconciliation.

### Derived target state (not stored)
_No standalone derivation helper exists: nothing on the write path
derives state, and the one reader (`findForwardLinkHealth`) settles `broken` from
`toPage == null` and `trashed` with a status condition in the grant-filtered target query it already
has to issue._
```typescript
type LinkTargetState = 'normal' | 'trashed' | 'broken';
// broken  := toPage == null
// trashed := toPage resolves to a page whose status is "in trash"
// normal  := toPage resolves to an active page
```

### DTOs
```typescript
// Incoming backlinks (findBacklinks): always live, readable source pages — no health to report.
interface IBacklink {
  pageId: string;
  path: string;
}
// Outgoing link health (findForwardLinkHealth): a page the subject links out to, plus its state.
interface ILinkTarget {
  // null exactly when targetState is 'broken': a broken row is `toPage == null`, so there
  // is no page id to report. Non-null for 'trashed' (and 'normal', which this read never
  // returns). Making it required-string would be unsatisfiable for the broken case.
  pageId: string | null;
  // The target page's CURRENT path when it exists; the row's own `toPath` when broken.
  path: string;
  targetState: LinkTargetState; // required — a health row is meaningless without it
}

interface IBacklinkResponse {
  backlinks: IBacklink[];
  // trashed/broken outbound targets of the same page.
  // null: the forward-link lookup failed; [] : no problematic links
  linkTargets: ILinkTarget[] | null;
}
```

## Error Handling

### Error Strategy
- Extraction/sync failures are logged with `{ err, pageId, attempts }` context (no path) and never
  propagate to break the originating save (listener is decoupled from the save transaction). A page
  whose upsert fails is retried up to `MAX_UPSERT_ATTEMPTS` (5) with `RETRY_BACKOFF_MS` (5000 ms)
  between drains, then logged as given up. A delete-family reconcile is retried the same way
  (`MAX_RETRY_ATTEMPTS` = 5, `RETRY_BACKOFF_MS` = 5000 in `page-link-service-handlers.ts`) per chunk,
  and logged with `{ err, pageIds }` when every attempt fails; the backfill is the clean-up path.
- Read endpoint returns `404` if the subject page does not exist **or** the viewer cannot read it
  — one status for both, so the endpoint is no existence oracle
  (`apps/app/.claude/rules/page-write-action-403-404.md`) — and otherwise returns only
  permission-filtered results (never partial-leak on error). The check is load-bearing for
  forward-link health: a broken row's `path` is text from the subject page's body, which "leaks
  nothing" only because the viewer can read that body. Readability is `Page.isAccessiblePageByViewer`
  (anyone-with-the-link included, empty pages included, user pages hidden under
  `security:disableUserPages`), the same answer a page view gets. The viewer's group ids are resolved
  once per request (`findUserGroupIdsForViewer`) and passed to both this check and `findBacklinks`.

### Error Categories and Responses
- **User errors (4xx)**: invalid/missing `pageId` → 400 via validator; subject page missing or not readable → 404 (one status for both).
- **System errors (5xx)**: DB/resolution failure → 500 with generic message; details logged only.
  The one exception is the forward-link read: its failure is logged and answered with 200 and
  `linkTargets: null`, so the secondary read cannot take down the backlinks list. `null` (not `[]`)
  keeps a failed lookup distinguishable from "no problematic links".
- **Business-logic**: an unresolved `toPath` is **not** an error — it is the `broken` state.

### Monitoring
- Handler and queue failures are logged at error with the context above; the pacing validator
  logs an unusable config value at warn. There are no per-outcome debug logs (rows written/removed,
  unresolved count).

## Testing Strategy

### Unit Tests
- `extractInternalLinkPaths`: Markdown `[x](/a)`, wiki `[[l>/a]]` / `[[./child]]`, raw `<a href>`
  all yield resolved internal paths (1.2); external/`#`-anchor/code-fence links excluded
  (1.3, 1.4); duplicates collapsed and the **path** self-link dropped (1.5, 1.6 — permalink
  self-links are dropped at sync, covered in integration); relative resolution uses the correct
  per-type base. A same-host absolute URL (`https://<siteUrl-host>/a/b`) yields
  `/a/b` while a different-host URL is excluded (1.10); with `siteUrl` undefined, absolute URLs are
  excluded (1.11); a permalink `/{id}` is returned verbatim (1.9).
- `resolveToPageIds`: single and double redirect chains resolve to `.end.toPath`; a redirect wins over
  a live page at the same path (matching page view), and a path with no redirect resolves to its own
  live page; no page + no redirect → absent from the map (5.1–5.3). Redirects are consulted for
  every path, not only for the ones that missed. Two paths whose chains converge on one endpoint
  both land in the result (the map is keyed by input). A permalink `toPath` resolves directly by id
  (no path/redirect lookup) and is absent when no page has that id (1.9, 5.4). Several paths resolve
  in one redirect lookup, a cycle advances exactly one hop rather than hanging or falling out, and a
  target in the trash resolves rather than reading as broken (6.1). A mixed batch of permalinks
  and paths resolves both in one call.
- `PageRedirect.retrievePageRedirectEndpointsBatch`: one chain endpoint per requested `fromPath`;
  unrequested paths excluded; an empty input runs no aggregation; a given `maxDepth` stops the walk
  while the default walks the chain to its real end; two documents sharing a `fromPath` resolve to
  the first and log a warning. The existing `retrievePageRedirectEndpoints` tests double as the
  regression net for the shared pipeline, and one of them pins that page view stays uncapped.
- `reconcileDeletedPages` (service): trashed page → no-op; permanently-gone page → delegates to
  `removeLinksForPages` (3.3, 6.2).
- `reResolveByToPath`: forwards the target the resolver reports for the path, and forwards `null`
  when the path is absent from the map (so a row can return to broken); resolves and writes the
  paths that redirect to it as well, each carrying the resolver's own verdict rather than the
  target's (5.1, 5.2).
- `retrieveFromPathsRedirectingTo`: every `fromPath` whose chain reaches the path at any depth,
  unrelated redirects excluded, empty when none, and a given cap stops the walk while the default
  reaches the chain's real start.

### Integration Tests
- create/update events drive `PageLink` rows so a page's links appear as backlinks on targets,
  and edits add/remove them (3.1, 3.2). A page that links to its own permalink (`/{own id}`) is
  excluded from its own backlinks (1.6); a permalink-based backlink keeps resolving after the
  target is renamed/moved with no index writes (5.4).
- Backlinks read excludes pages the viewer cannot read, including from any derived count
  (2.1–2.3); grant change flips visibility on the next read (2.4).
- Rename/move: inbound links continue resolving to the page at its new path without index
  writes; descendant move behaves identically (5.1, 5.2).
- `removeLinksForPages` write semantics against a real collection (the observable contract is the
  resulting rows): the gone pages' outbound rows are deleted, inbound caches pointing at them are
  nulled while the rows and their `toPath` survive, unrelated rows are untouched, a batch is handled
  including a row that is both a gone source and a gone target (deleted, not merely nulled), and it
  is idempotent. Mutation-checked: an over-broad `deleteMany`/update filter fails the suite.
- `repointInboundLinks` write semantics, driven through `reResolveByToPath` against a real
  collection (there is no unit spec: the observable contract is the resulting rows, and asserting
  the `updateMany` filter instead would spy on the mechanism). Rows at the path are repointed
  (stale non-null cache → new occupant, and `null` → healed), rows at other paths untouched, and
  the row whose own source is the target is cleared while the rest of the path is still repointed
  (1.6, 5.1, 5.2). A `toPath` that is not a non-empty string is refused without writing anything.
- Re-resolve reaches rows that name a redirecting path, not only exact `toPath` matches: a page
  created at a path that another path redirects to repoints those rows too (5.1, 5.2).
- Trash → derived `trashed`; permanent delete → `broken`; restore → `normal` (6.1–6.3).
- Backfill: rows produced for pre-existing pages match the live create/update path (4.2); running
  the job twice, or resuming after an interrupted run, produces no duplicate rows (4.3); the
  atomic claim prevents two instances/loops from double-processing.

### E2E / UI Tests
- Backlinks tab on a page lists linking pages with title + path; empty state when none
  (1.1, 1.7, 1.8).
- Editor viewing a page that links to a trashed/permanently-deleted page sees the
  trashed/broken indicator (6.4).

### Performance / Load
- Backlinks read for a heavily-linked page returns in interactive time (<~1s) on a ≥100k-page
  dataset, exercising the `{toPage}` index and the viewer filter (3.4).

## Security Considerations

- The data-exposure surfaces are the read endpoint's three reads: the viewed-page gate
  (`isPageReadableByViewer`), `findBacklinks`, and `findForwardLinkHealth`.
  - **Viewed-page gate.** `isPageReadableByViewer` is `Page.isAccessiblePageByViewer(..., true)`, the
    answer a page view gets: "anyone with the link" (link-only) pages and empty pages pass, user
    pages are hidden under `security:disableUserPages`. It runs before either read, and its failure
    is the same 404 as a missing page, so the endpoint is no existence oracle.
  - **`findForwardLinkHealth`** returns target paths, so it routes the target set through the viewer
    filter and reports a broken row's own `toPath` only (text from the readable subject page's body);
    a target the viewer cannot read is omitted rather than reported (see § PageLinkService).
  - **`findBacklinks`** **must** route the source ids through the
  shared viewer/grant filter (`PageQueryBuilder.addViewerCondition`, the same filter
  `findByIdsAndViewer` applies) and **never return raw `PageLink` paths**. `toPath` strings are page
  paths and could reveal restricted pages' existence if returned unfiltered — so the DTO is built
  solely from permission-filtered page documents (only their `_id`/`path` are read). User pages are
  also dropped while `security:disableUserPages` is on — that setting is not part of the grant
  condition, so the grant filter alone does not hide them.
- `pageId` is validated as a MongoId; no regex is built from user input for MongoDB.

## Performance & Scalability

- Reads are two indexed queries (`{toPage}` lookup, then `_id`-`$in` viewer filter); no
  per-request body parsing. Target: <~1s at ≥100k pages (3.4).
- Writes happen off the response path via the event listener; extraction uses a trimmed
  processor (link plugins only) to bound per-save cost (~120–140 ms for a 60 KB body).
- **Write-side burst control** (requirement 3.5). Extraction is CPU-bound and runs on the single JS
  thread, so N saves landing together would otherwise block the event loop for N × per-parse cost
  back-to-back. Two scenarios, one mechanism:
  - *Same page, rapid saves* (e.g. a shared collaborative doc saved several times in a window) — a
    `Set<pageId>` coalesces them to one run. Naturally low-pressure: a Yjs document is shared, so
    N co-editors produce **one** `update` event per explicit save, not N, and there is no autosave —
    the event fires only on an explicit save (`updatePage`).
  - *Many distinct pages saved at once* — the coalescing queue paces itself by **duty cycle over
    measured extraction time**: after each page it rests `elapsed x (100 - duty) / duty`, so its
    share of the event loop holds at `backlinks:dutyCyclePercent`
    (`BACKLINKS_DUTY_CYCLE_PERCENT`, default 20) whatever a page costs. The drain then runs until
    the queue is empty; there is no per-tick page budget. `backlinks:drainIntervalMs`
    (`BACKLINKS_DRAIN_INTERVAL_MS`) is only the coalescing window before a drain starts.
    - **Why not a pages-per-tick budget**: a
      page is the wrong unit, because extraction cost spans ~700x across real bodies — measured
      1.6 ms at 0.2 KiB, 8.4 ms at 3.2 KiB, 88 ms at 32.6 KiB, 1116 ms at 333 KiB. A fixed
      3 pages/tick would be a ~2.5% duty cycle for typical pages (a 10k-page import trailing
      by ~55 min) while still admitting ~3.3 s of blocking for three large ones. Resting in
      proportion to measured cost makes small pages effectively burst and large pages throttle
      themselves, off one operator knob.
    - **The charge is capped**: the measured time is bounded by `MAX_CHARGED_WORK_MS` (5000)
      before the rest is computed, so the configured duty stays exact for every legitimate
      measurement and one pathological page cannot park the queue indefinitely.
    - **Config validity** (`upsert-queue-pacing.ts`): `backlinks:drainIntervalMs` must be a positive
      integer and `backlinks:dutyCyclePercent` an integer in 1-100 (100 means never rest). Each value
      is validated on its own and falls back, with a warning, to its default in `CONFIG_DEFINITIONS`
      when unusable. This matters because a malformed numeric env var arrives as `NaN`, and a `NaN`
      rest is coerced to 0 by `setTimeout`, which would silently disable pacing.
    - **Why the measurement is narrow**: only `extractInternalLinkPaths` is timed, not the whole
      upsert. The surrounding DB round-trips yield the loop, so charging them would rest the queue
      for time it never occupied. A failure is charged its elapsed time instead, since a throw
      after a completed extraction never reports the cost.
    - **Why no page cap remains**: every page that extracts incurs a proportional rest and awaits
      its own DB reads, so a cap guards nothing and only inserts dead time between chunks
      (measured ~56% of the throughput for small pages, the bulk-import case this exists to speed
      up).
    - **Accepted limitation**: a page whose upsert fails is retried on a later
      drain after `RETRY_BACKOFF_MS` (5000 ms), up to `MAX_UPSERT_ATTEMPTS` (5); past that the queue gives up and
      logs it, and the page's links stay stale until its next save or the backfill (B3). The drain
      timer is shared, so a save arriving during a retry backoff waits for it too.
  - The pacing is about spreading work over time (yielding between parses), not parallelism —
    concurrency buys nothing for CPU-bound work on one thread.
  - Trade-off: the index trails the save by the coalescing window plus the time to drain the pages
    queued ahead of it — each charged extraction costs roughly `charged × 100 / duty` of wall-clock
    (work plus rest), so the lag is bounded by queue depth × per-page cost at the configured duty,
    not by a tick count. Acceptable, since the listener is already fire-and-forget and eventually
    consistent.
- **Backfill** is the only bulk-CPU operation. It runs online but on the single JS thread, so its
  per-page rest (duty cycle) and its bounded continuous block (one page) bound latency impact on live
  traffic; the in-memory `{path→_id}` map keeps link resolution CPU-bound, not round-trip-bound.
  Measured by B3.4 on an assumed mix averaging 7.9 KB: a page cycle averages 20 ms (median 13 ms),
  so a run takes about 1.5 min per 1,000 pages at the defaults and about 0.35–0.4 min at full speed.
  Body reads remain one DB read per page (see Batched I/O in the Batch / Job Contract).

## Migration Strategy

One index migration, no data migration: `migrations/20260901064500-add-indexes-to-pagelinks.js`
provisions the three `pagelinks` indexes at boot (instant on an empty collection); the only bulk step
is the online throttled backfill job after boot.

> **Why the indexes need a migration at all.** `pagelinks` is Prisma-only — no mongoose schema means
> no `autoIndex` on connect, and nothing in this repo runs `prisma db push`, so schema.prisma's
> `@@index`/`@@unique` declarations describe the indexes but create none. The migration is the only
> thing that creates them in production. `server/models/page-link-indexes.ts` repeats the same list
> for the integration harness (which skips migrations on the default in-memory MongoDB); the
> index-inventory assertion in `page-link-read-perf.integ.ts` fails on any drift between the two.
>
> **Leftover indexes from earlier builds.** A dev or staging instance created under the pre-Prisma
> mongoose schema may still carry the redundant standalone `fromPage_1`, which the current
> design omits — `createIndex` adds, it never removes. Harmless while the feature is unreleased; **once
> `pagelinks` has shipped, an index removal needs its own migration with an explicit `dropIndex`.**

```mermaid
graph TB
    Boot[boot: migrate-mongo] --> Idx[index migration creates pagelinks indexes]
    Idx --> Serve[app serves traffic]
    Serve --> Gate{admin start request, or a run whose lease expired}
    Gate -- no --> Gate
    Gate -- yes --> Claim{atomic claim job doc}
    Claim -- claimed --> Page[next page in id order]
    Page --> Map[resolve via in-memory path to id map]
    Map --> Bulk[upsert the page rows]
    Bulk --> Rest[rest in proportion to the work]
    Rest --> Cp{checkpoint due}
    Cp -- yes --> Save[persist marker and renew lease]
    Cp -- no --> Done
    Cp -- stop requested --> Stop[mark stopped, keep marker]
    Save --> Done{all pages in the run range processed}
    Done -- no --> Page
    Done -- yes --> Mark[mark run complete and record coverage]
```

- **No boot downtime**: the index migration on the empty `pagelinks` collection is effectively instant. The
  wiki is online throughout the backfill; pre-existing backlinks fill in progressively.
- **Backfill wall-clock (measured by B3.4, default pacing)**:
  - about 1.5 min per 1,000 pages, so 65 min for 45k pages, the largest known wiki, and about
    4–5 min for most wikis (under 3k pages);
  - measured on an assumed body mix with a local database, so real cloud runs are slower.

  See `research.md` ("Decision: backfill pacing defaults and per-app limits after the performance run (B3.4)") and tasks.md (B3.4, Result) for the run and its caveats.
- Rollback: stop the job and drop the `PageLink` collection (indexes go with it). Recovery from a
  crash = resume from the progress marker; idempotent upserts make partial progress safe.

# Design Document

## What belongs in this document

This document is the starting point for the next change to backlinks, not a record of how it was
implemented. Before adding anything, ask: **could a reader reconstruct this by reading the code and
the test files?** If yes, it does not belong here.

| Write it | Don't write it |
|---|---|
| Facts that took real research to reach — behavior that isn't obvious from a quick read of the code; hidden behavior of an external library | Function signatures, file-layout diagrams, "which file holds what" |
| Why an unusual design was chosen — **especially the shapes that were tried and rejected, and why** | Straightforward explanations of a straightforward implementation |
| What automated tests **cannot** catch (the residual gaps) | Enumerations of which tests cover what — read the test files instead |
| Manual verification procedures not derivable from code: how to build the reproduction environment, what to look at, the baseline/threshold values that mean pass/fail | Whether there is a diff, when it was implemented, and other point-in-time history |

**When in doubt, leave it out.** Code-readable content goes stale the moment the code changes, and
one stale section costs the whole document its credibility.

This document states each decision with its pass/fail thresholds and verification procedures;
`research.md` holds the findings, rejected alternatives and raw measurements behind them. Each
rationale is written once, and the other file points to it.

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
  (consumed read-only via `crowi.events.page`). Two exceptions exist for backlinks: the
  `copyDescendants` event that the duplicate module emits (no existing event carries the copies'
  ids), and the rename's `updateMany` emit, which comes before the redirect insert so that a failed
  insert cannot drop it.
- The grant/permission model and its condition generator (consumed via the shared viewer/grant
  filter — `PageQueryBuilder.addViewerCondition` / `generateGrantCondition`, as `findByIdsAndViewer`
  also does).
- Markdown/wiki-link parsing and link resolution rules (consumed via existing remark/rehype
  plugins; no syntax owned here).
- `PageRedirect` creation/cleanup (consumed read-only via
  `retrievePageRedirectEndpointsBatch`; see § resolveToPageIds — the batch static itself is owned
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
  path that stops emitting `rename` / `updateMany` / `copyDescendants`: the pages it writes are not
  re-extracted.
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
  backlinks follows that precedent. `PageService` changes only where no existing event would do
  (§ Out of Boundary).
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

## File Structure Plan

The feature lives in `apps/app/src/features/backlinks/` (`interfaces/`, `server/{models,services,routes}`,
`client/{stores,hooks,utils,components}`); the tree itself is the file inventory. What matters is
where the seams sit:

- **Extraction is pure.** `extractInternalLinkPaths` takes everything as parameters (body, page path,
  `siteUrl`) and reads no config or database, so the live drain and the backfill share it.
- **Resolution is stateless, not pure.** `resolveToPageIds` reads `Page` and the Prisma
  `pageredirects` extension, holds no state, and is tested against a real collection. It serves the
  live path only; the backfill resolves through its own in-memory map (§ PageLinkBackfillCron).
- **One framework adapter.** `PageLinkService` is the only module that knows Crowi: event wiring,
  config access, and holding the backfill poll (started at boot or on the admin's request, see the
  Batch / Job Contract). It hands page ids to the coalescing queue; Crowi-free handlers own the
  lifecycle logic.
- **The backfill is a sub-module** (`server/services/backfill/`) whose barrel exposes only what
  `PageLinkService` and the admin routes use.
- **Redirect walks stay on the `PageRedirect` model**, not in this feature, so page view and the
  link index share one pipeline (§ resolveToPageIds).
- **Admin UI placement.** The backfill section mounts in the App settings page after page bulk
  export — a one-off data job beside the other ones there — with no new admin route or menu entry.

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

### Read flow: backlinks (permission-filtered)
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

## Components and Interfaces

### Data / Server logic

#### PageLink model

**Invariants**
- `toPath` is the **source of truth** (exactly what the body resolves to); `toPage` is a derived
  `_id` cache, always computed from `toPath`, never the reverse.
- At most one row per `(fromPage, toPath)` (unique index) → requirement 1.5.
- `toPage` is `null` **only** when no live page and no redirect chain resolves `toPath`.
- For a **permalink** row, `toPath` is the resolved `/{pageId}` and `toPage` is the page with that
  `_id` (or `null` if no such page exists); this row is rename-immune by construction (5.4).

**Storage**
- **Prisma-only collection** (`pagelinks`, no mongoose schema, no `__v`). It joins the repo's
  prisma-only pattern (`auditlog_es_sync_status`, `changestream_resume_tokens`) rather than the
  mongoose-schema-plus-extension shape the `mongoose-to-prisma` skill produces for models that
  predate Prisma, because it was greenfield.
- **Three indexes**, created by a migration (§ Migration Strategy): unique `fromPage_1_toPath_1`,
  `toPage_1`, `toPath_1`. There is deliberately **no standalone `fromPage_1`** — `fromPage` is the
  compound's prefix, so every `fromPage`-only lookup already rides it. `fromPage_1_toPath_1` is a
  correctness constraint, not tuning: `replaceOutboundLinks` upserts against that filter. A
  `{toPage, fromPage}` compound was measured and rejected (research.md, "Decision: no
  `{toPage, fromPage}` compound index").

**Raw-command rule.** Several statics use `client.$runCommandRaw` because Prisma's query API
cannot express what they need (no bulk-upsert API; `repointInboundLinks` needs a pipeline update).
MongoDB reports per-statement failures *inside* an `ok: 1` reply, so **every raw write passes its
reply through `throwOnWriteErrors`**, which throws on both `writeErrors` and `writeConcernError` —
parity with the `bulkWrite(..., { ordered: true })` these replaced, which threw on both. Do not add
try/catch at call sites; `PageLinkUpsertQueue` is the error boundary.

**Statics are named for their mechanism; services own the decision.** `replaceOutboundLinks`,
`repointInboundLinks` and `removeLinksForPages` write unconditionally. `syncOutboundLinks` (drops
self-links), `reResolveByToPath` (resolves the target) and `reconcileDeletedPages` (trashed vs.
gone) decide what to write. So the derived `toPage` is always what the shared resolver reports,
never a value a caller supplies.

**`repointInboundLinks`** points the rows matching `toPath` at an already-resolved `toPage` (`null` =
broken). It **clears** the row whose own source is the target (a page is never its own backlink)
rather than skipping it — skipping would preserve whatever page occupied the path when that source
was last saved, leaving it listed as a backlink of a page its body no longer points to. The row is
cleared, not deleted: row existence stays owned by `replaceOutboundLinks`, and `dropSelfLinks`
removes it on the source's next save.
- A self row therefore reads as `broken` under the derived target state (`broken := toPage ==
  null`) even though the path resolves. It is transient, so `findForwardLinkHealth` must not report
  it.
- Both arguments are validated: `toPath` unless it is a non-empty string, `toPage` unless it is an
  ObjectId or null. `toPath` becomes a query filter where an operator object would match every row,
  and `toPage` goes into an aggregation pipeline, which is not type-checked, so an expression object
  there would be evaluated into the column. Nothing casts either argument on the way to the server,
  because this is a `$runCommandRaw` pipeline update.
- The two writes are one pipeline update, so a row is never momentarily its own backlink and a
  failure cannot leave it that way.

**`removeLinksForPages`** is **two writes, not one**: delete the gone pages' outbound rows
(`fromPage $in ids`), then null every inbound cache pointing at them (`toPage $in ids` → `toPage:
null`, which reads as `broken`). Outbound goes first because those rows have lost their source and
could still surface as a phantom backlink. Both filters ride existing indexes.
- **The two halves cannot use the same API.** The delete is plain `deleteMany` through the Prisma
  query API. The inbound null **must** be `$runCommandRaw` + `throwOnWriteErrors`, for two
  independent reasons: `pagelinks.updateMany`'s generated data input accepts **only `toPath`** — the
  relation scalars are not settable through it (`Unknown argument 'toPageId'`), nor via the relation
  (`toPage: { disconnect: true }`) — **and** the client-wide `$allModels.update` /
  `$allModels.updateMany` extensions in `utils/prisma.ts` inject `v: { increment: 1 }` for mongoose
  optimistic-concurrency parity, a field this collection does not have. So *any* update on
  `pagelinks` through the query API is a `PrismaClientValidationError`.
- No argument validation, unlike `repointInboundLinks`: every id is stringified and wrapped as
  `$oid` (or cast by Prisma), so an operator object degrades to a malformed id the server rejects.
- Not a transaction: the index is a derived cache, the two halves are independently idempotent, and
  single-command writes keep the collection standalone-MongoDB compatible.

**Batching is the caller's job, not the primitives'.** Every write primitive sends its whole
work-set in a single command — `removeLinksForPages` puts all of `pageIds` in one `$in`,
`replaceOutboundLinks` emits one update statement per extracted row plus a `$nin` over every path.
A large enough work-set approaches MongoDB's 16MB command cap (and, for `replaceOutboundLinks`, the
100,000-statement batch cap), and the command is rejected whole: the write throws and the rows stay
as they were until the caller writes them again. None of the primitives chunk internally: **the
precondition, not the loop, is the contract** — it is stated on `removeLinksForPages`' JSDoc — and
chunking belongs to whichever caller can see the payload size.

**Delete-family payloads are not uniformly bounded, so the handlers chunk every delete-family
event.** The recursive complete-delete and empty-trash paths funnel through
`createBatchStream(BULK_REINDEX_SIZE)` (100) before `syncDescendantsDelete` fires, but group
deletion (`handlePrivatePagesForGroupsToDelete`) loads every private page granted to the deleted
groups with an unbounded `Page.find` and passes them to `deleteMultipleCompletely` in one call, so
one payload can carry thousands of pages. `handlePagesDelete` therefore splits whatever it receives
into chunks of `BULK_REINDEX_SIZE` and reconciles them sequentially, so no event depends on how the
emitting `PageService` caller assembled its pages. The unbounded `Page.find` itself is a
`PageService` memory concern outside this boundary.

**A failed chunk is retried, then given up.** `reconcileDeletedPages` is attempted up to 5 times
per chunk, 5 s apart; if every attempt fails, the chunk's page ids are logged at error and the
remaining chunks are still processed. Nothing removes those rows later — the backfill never visits a
page that no longer exists. They are filtered at read instead: a gone source matches no page in
`findBacklinks`' grant query, and an inbound row still holding a gone page's id is reported
`broken` by `findDanglingTargets`.

#### extractInternalLinkPaths

- **Async because the markdown stack is lazy-loaded.** The module sits in the server boot graph
  (crowi → PageLinkService → handlers), so the unified / remark / rehype plugins are pulled in with
  dynamic `import()` inside the function instead of at top level (~16 MiB RSS otherwise paid by
  every deployment). Extraction runs off the request path on the drain timer, so the first-load cost
  is not user-visible. See `apps/app/.claude/rules/server-boot-imports.md`.
- **The renderer's own link plugins, trimmed.** A unified processor reuses the remark/rehype link
  plugins (`pukiwikiLikeLinker`, `relativeLinksByPukiwikiLikeLinker`, `relativeLinks`) with
  `rehype-raw`, and skips sanitize / katex / math, so the index sees the links the renderer shows
  without a second parser. `relativeLinks` resolves relative hrefs but **leaves absolute
  `http(s)://` URLs untouched**, so the collector classifies every `href` itself.
- **Classification is by host, not by scheme, mirroring `NextLink.isExternalLink`.** A fragment-only
  href (`#…`) is dropped (1.3). A relative or root-absolute href resolves onto a fixed sentinel host
  and is internal by construction, permalink `/{id}` included. An absolute URL is internal **iff**
  `siteUrl` is set, parses, **and** has the same host (1.10); scheme and port are ignored, as in
  `NextLink`. An unset or unparseable `siteUrl` makes no absolute URL internal (1.11). `mailto:` and
  protocol-relative hrefs need no special case — their host does not match. The result is
  independent of authoring form: `[x](url)` and a bare autolink are the same `<a href>` in the HAST,
  and links in code never appear as `<a>` (1.4).
- **Decode before normalize.** The pathname (query and fragment stripped) is percent-decoded, then
  `normalizePath`ed: stored page paths are decoded, so a non-ASCII path matches `Page.path` only when
  decoded first. A malformed escape drops the link. Survivors must pass `isCreatablePage`; a
  bare-ObjectId permalink `/{id}` passes it, so permalink targets are returned verbatim and resolved
  by id downstream (1.9). The list is deduped (1.5).
- **Self-links are dropped in two places.** A **path** self-link (equal to `normalizePath(pagePath)`)
  is dropped here. A **permalink** self-link cannot be recognized without resolving it, so it is
  dropped at sync (§ PageLinkService, Event Contract) (1.6).
- **Pure.** `siteUrl` is an injected parameter; the service reads `app:siteUrl` and passes it in.

#### resolveToPageIds

- **Batched.** A page carries many links and every save re-resolves all of them, so the resolver
  takes the whole set and answers with one `$in` query per stage. Keys are always the **input**
  string, never a redirect endpoint, so a caller's stored `toPath` stays faithful to the body.
  Inputs that resolve to no page are absent from the map. Resolving per link would make the number
  of DB round-trips scale with a page's link count, which the coalescing drain (3.5) exists to bound.
- **Order.** Permalink inputs (`isPermalink`) → one `Page.find({_id: {$in}})`: the id *is* the
  target, so no path lookup and no redirect-following. The rest → one path query over non-empty
  pages (the `isEmpty` clause matches `findByPath`, including the v4-compat `null`) and, concurrently,
  `PageRedirect.retrievePageRedirectEndpointsBatch(paths, REDIRECT_CHAIN_MAX_DEPTH)`. A path with a
  redirect resolves at its chain's `end.toPath`, a path without one at its own live page, else it is
  absent. Endpoints the path query did not already answer need one more path query.
- **A redirect on the path outranks a live page at it**, because that is what page view does:
  `resolvePathAndCheckIdentical` (`pages/[[...path]]/page-data-props.ts`) follows a redirect
  whenever one exists, without looking for a live page at the requested path. A live page and a
  redirect coexist at one path in ordinary operation on a not-yet-migrated install: `createV4`,
  taken whenever `app:isV5Compatible` is false, never touches `PageRedirect`. (The v5 `create`
  deletes the path's redirect before writing the page and refuses to create when that fails, but
  data written before it did so can still hold both.) Matching the precedence keeps a backlink from
  being filed under a page no click reaches, which is why the redirect lookup cannot stop at the
  paths that missed.
  - **Cost, accepted deliberately**: one aggregation on every save of a page that has links, and
    three concurrent queries instead of two when everything resolves. Restoring live-page-first to
    win that query back reintroduces the disagreement; the v4 path keeps it necessary.
- **Cycles resolve one hop, they do not fall out as unresolved.** `$graphLookup` visits each
  document once, so a cycle brings the walk back to the starting document, which is then the
  deepest hop — `end` collapses to `start`. Never a hang, and page view lands on the same hop
  because it reads the same static.
- **Redirect walks live on the `PageRedirect` model, not here.** The singular
  `retrievePageRedirectEndpoints` (page view) is a lookup over `retrievePageRedirectEndpointsBatch`,
  so the `$match` + `$graphLookup` pipeline and the deepest-hop rule exist once and cannot drift
  between the page-view redirect and the link index. The reverse walk
  (`retrieveFromPathsRedirectingTo`: which paths reach a given one) is a model static too, and
  `removePageRedirectsByToPath` is implemented over it. Sharing the pipeline only makes the two agree
  about *where a chain ends*; the live-page-versus-redirect precedence above is this resolver's own
  decision.
  - **Duplicate `fromPath`: first match wins, with a `logger.warn` naming it.** `fromPath` is
    unique-indexed, but MongoDB refuses to build a unique index over a collection that already holds
    duplicates (this one was populated by a data migration) and the app boots anyway, so duplicates
    are reachable. Without the explicit first-wins, aggregation order, which is not guaranteed,
    would pick the winner.
- **The depth cap is the caller's, not the pipeline's.** The save path passes `REDIRECT_CHAIN_MAX_DEPTH`
  because it runs on every save and `$graphLookup` is memory-bound at 100MB with no spill to disk.
  Page view calls the same static with no cap: shortening a chain there would answer an old URL
  with a not-found for a page that was renamed more times than the cap.
- **Breadth is bounded by the model, not here.** `retrievePageRedirectEndpointsBatch` dedupes
  `fromPaths` and runs one aggregation per chunk of `FROM_PATHS_CHUNK_SIZE` (100), so the resolver
  passes every link path on the page without sizing its input.
- **Permalink targets are the strongest case (1.9, 5.4)**: `toPath` already encodes the immutable
  `_id`, so `toPage` is permanent and immune to rename/move/redirect. (`isPermalink` has already
  validated a 24-hex ObjectId, so the id lookup is safe.)
- **Live path only.** This resolver runs on create/update and on the read path, where a per-page
  batch is negligible. The **backfill must not call it per page** — at millions of pages that is
  millions of DB round-trips. The backfill resolves against an in-memory `{path → _id}` map built
  once (§ PageLinkBackfillCron) and does not follow redirects: a backfilled link to a renamed path
  reads `broken` until the next save of the linking page, or of the target (via
  `reResolveByToPath`).

#### PageLinkService (event listener + read)

The only framework adapter: it subscribes to page events (wired in `crowi` setup like `search.ts`),
keeps `PageLink` in sync through the queue and the handlers, and
serves the backlinks and forward-health reads.

##### Event Contract
- Subscribed events:
  - `create (page, user)`, `update (page, user)`, `revert (page, user)` → `enqueue(page._id)`; the
    drain runs one upsert path for all three: extract the body → resolve → `syncOutboundLinks` →
    `reResolveByToPath(page.path)` (correct stale caches from a prior occupant — match on
    `toPath`, not `toPage:null`; and on every path whose redirect chain reaches it, since those
    rows resolve here too). The reverse redirect walk only nominates those rows; `resolveToPageIds`
    decides where each lands, because a longer chain can carry a row past this path, so the reverse
    hop never supplies the target. `reResolveByToPath` runs for every upsert, not only on create: a
    restore or a rename-by-update changes which page occupies a path. `revert` is the restore
    event; it is how a restored page's own outbound rows are re-extracted.
  - `rename ({ page, oldPath, newPath, user })` → `enqueue(page._id)`;
    `updateMany (pages, user, extras)` → `enqueue` each non-empty page of the batch (the descendants
    a rename moved, still at their old paths: the drain re-reads them);
    `copyDescendants ({ pageIds })` → `enqueue` each id (the copies one batch of a recursive
    duplicate stored). So exactly the pages a rename or duplicate wrote in bulk run the same upsert
    path page by page: the moved pages' relative links, and the copies' outbound and inbound rows.
    - **Both batch events are emitted right after the write that stores the pages**, before any later
      step that can fail (the redirect insert; the duplicate's progress record and tag copy). A
      batch announced only after such a step would never be re-extracted.
    - No body-size cap, unlike the backfill: the drain's per-page rest keeps the worst stall at one
      page's extraction, as for a normal save.
    - Rationale, and why not `syncDescendantsUpdate`: research.md, subtree-events decision.
  - Note: handlers call the `syncOutboundLinks` / `reResolveByToPath` **services** (which drop
    self-links and resolve the target, then persist), never the raw
    `PageLink.replaceOutboundLinks` / `PageLink.repointInboundLinks` model statics directly.
    `syncOutboundLinks` drops any resolved row whose `toPage` equals `fromPage`, which removes a
    **permalink** self-link (`/{own _id}`) and any other alias that resolves back to the source (1.6).
  - `delete (targetPage, deletedPage, user)`, `deleteCompletely (page, user)`,
    `syncDescendantsDelete (pages[], user)` → `abandon(ids)` on the queue, then
    `handlePagesDelete(ids)`: chunks of `BULK_REINDEX_SIZE`, each passed to
    `reconcileDeletedPages` and retried (see § PageLink model). Every delete-family payload is
    chunked.
  - **Payload shapes are pinned by a spec**, because `EventEmitter.on` types a listener as
    `(...args: any[])`, so the shape a listener declares is unverified: `syncDescendantsDelete`
    carries an **array** while `delete` / `deleteCompletely` carry one document, and reading the
    array as one document settles nothing, silently.
- Ordering/delivery: listeners run asynchronously after the lifecycle op (fire-and-forget, like
  search indexing); the index trails the HTTP response by that window. No cross-event ordering
  assumptions; handlers are idempotent and tolerate missing bodies and already-deleted pages.
- Write-side coalescing (requirement 3.5): `create`/`update` do **not** extract inline in the event
  callback. They mark the page dirty (`Set<pageId>` — ids only, never the event's document or body)
  and a drain timer fires after the coalescing window (`backlinks:drainIntervalMs`), running the
  upsert handler once per page with the **latest** page and revision body (re-read from the DB at
  drain time, never taken from the event payload). This is safe because the
  upsert is idempotent last-writer-wins, so intermediate saves carry no information. Properties:
  - **Same page saved repeatedly** → the `Set` collapses it to one extraction run.
  - **Many distinct pages saved at once** → the drain rests after each page in proportion to the
    extraction time it measured, so a burst of full-body parses is spread over time by cost instead
    of blocking the single JS thread back-to-back. Cost, not page count, is the unit — see
    § Live drain: coalescing and pacing.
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
  - **Best-effort, per-instance**: the set is in-memory. A restart drops pending work, and that
    page stays stale until its next save (§ Live drain: coalescing and pacing, accepted
    limitations); in multi-instance deployments the set is per-instance, which is safe
    (idempotent) but only coalesces per instance.

##### Service Interface
- `findBacklinks(toPageId, user, userGroups)`: `findBacklinkSources(toPageId)` → ids → route them
  through the shared viewer/grant filter (`PageQueryBuilder.addViewerCondition` — the same grant
  logic `findByIdsAndViewer` runs internally, unioning the viewer's normal and external user groups)
  with `addConditionToExcludeTrashed` to **exclude trashed source pages in-query** — and, while
  `security:disableUserPages` is on, `addConditionToListByNotMatchPathAndChildren('/user')`, since that
  setting sits outside the grant model and a public user page would otherwise still be listed — then
  `.select('_id path').lean()` and map to `IBacklink` (2.1–2.3). Empty array when none (1.7). The
  builder is used directly rather than the `findByIdsAndViewer` static because the grant filter
  alone does **not** exclude trashed pages (so exclusion must be explicit, and happens in the DB),
  and so only the two fields the DTO needs are hydrated.
- `findForwardLinkHealth(fromPageId, user, userGroups)`: rows where `fromPage == X`; derive each
  target's `LinkTargetState` (`toPage == null` → `broken`; target trashed → `trashed`; else
  `normal`); return the `trashed`/`broken` rows as `ILinkTarget` for the editor's attention (6.4).
  - **Viewer filtering is required here, unlike `findBacklinks`' source filtering.** `ILinkTarget`
    carries the target's `path`, and since resolution follows the rename chain, a `toPage` may
    point at a page that has since moved into an area the viewer cannot read — so the *target* set
    must go through the shared viewer/grant filter before the DTO is built, or this endpoint leaks
    private paths to anyone who can read the linking page. Resolution itself is grant-blind by
    design (it must match what a click does), so the filter belongs on this read path, not in
    `resolveToPageIds`.
  - **One query does both jobs for `trashed`.** Finding `trashed` targets needs the target page's
    `status`, and the leak fix needs the target pages run through the grant filter — the *same*
    documents, so it is a single `Page` query: the non-null `toPage` ids with `status: deleted`,
    through `addViewerCondition(user, userGroups, true)`, selecting `_id path`. Healthy targets —
    usually nearly all of them — are never sent back.
  - **A second query settles whether each cached target exists at all** (`findDanglingTargets`):
    every non-null `toPage`, `_id` only, with **no** viewer condition and no status condition. A
    read therefore costs the outbound-row read plus these two `Page` queries.
  - **`broken` rows (`toPage == null`) need no page lookup to be classified**, but a self-row filter
    still resolves their paths (`findPathsResolvingTo`) so a transient self row is not reported.
  - **It cannot reuse `buildVisibleSourcesQuery`.** That builder excludes trashed pages, and trashed
    targets are exactly what this read reports — so forward-health applies the grant condition
    **only**, plus the trashed-status condition.
  - **`path` is asymmetric by construction.** For a `trashed` row it is the target page's *current*
    `path`; for a `broken` row there is no page, so it is the row's own `toPath` — faithful to what
    the body links to. That is also why a broken row leaks nothing: `toPath` is text the linking
    page's own author wrote.
  - **A non-null `toPage` absent from the grant-filtered `trashed` result is omitted**, not reported
    as broken: "the viewer may not read it" and "the document is gone" are indistinguishable from
    that result set, and reporting the latter would leak the former's existence.
  - **A non-null `toPage` that matches no page at all is `broken`.** Normally a permanently-deleted
    target becomes `broken` through `toPage == null`, because the delete-family reconcile nulls the
    inbound cache. A row can still keep the id of a page that no longer exists when recording P's
    links raced the permanent delete of a target Q (P resolved Q's id, Q was deleted and its cleanup
    ran, then P's write put the id back), or when a delete reconcile failed every retry.
    `findDanglingTargets` reports those as `broken`, with the row's own `toPath` as `path`. Its
    existence check deliberately skips the viewer condition: a page the viewer cannot read still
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
    page's id. If it shows up, the fix belongs in the resolver (skipping empty pages in the id
    lookup, as the path lookup does), so the row caches `null` and reads `broken` with no change here.
  - A **self row** (cleared to `null` by `repointInboundLinks`) also reads as `broken` although its
    path resolves. It is transient and must **not** be reported — see § PageLink model.

### API

#### getBacklinksHandlerFactory (routes/backlinks.ts)

##### API Contract
| Method | Endpoint | Request | Response | Errors |
|--------|----------|---------|----------|--------|
| GET | `/_api/v3/page/backlinks` | query: `pageId` (MongoId) | `{ backlinks: IBacklink[], linkTargets: ILinkTarget[] \| null, indexState }` (`linkTargets: null` = forward-link lookup failed) | 400, 404, 500 (backlinks read or group lookup failed) |

- The viewer's groups are resolved once per request and passed to every read. The subject page is
  gated first: missing **or** not readable → the same 404 `notfound_or_forbidden`, so the endpoint
  is no existence oracle (§ Error Handling).
- The response carries only filtered pages, and no count derived from an unfiltered set → 2.2.
- **Forward-link health rides this endpoint rather than a second one.** It is keyed on the same
  `pageId`, has the same viewer and the same 404 semantics, and `BacklinksPanel` renders both
  sections at once — a separate route would mean a second round trip on every panel open, a second
  hook, and a second registration, for no independent cacheability. The two reads run concurrently,
  so the added field costs no extra latency; each applies its own filter (sources for `backlinks`,
  targets for `linkTargets`).
- `indexState` is the panel's backfill coverage summary (§ Batch, last bullet).

### Client

- **`useSWRxBacklinks` is plain `useSWR`, not `useSWRImmutable`**: grants can change while `pageId`
  and the user stay the same, so a reopened panel must revalidate rather than serve a stale cache
  for the session.
- The Backlinks tab of `PageAccessoriesModal` renders the incoming list (empty state per 1.7) and,
  below it, `LinkTargetsSection` — the "outgoing links needing attention" built from forward-health
  (6.4). Each row is `PagePathLabel` (the bolded last segment is the title, which the DTO does not
  carry separately; 1.8) linking to `/{pageId}`; a broken row has no `pageId` and renders unlinked.
- **`linkTargets` has three meanings in the panel**: a non-empty array renders the section; `[]` (the
  lookup succeeded, nothing wrong) renders nothing; `null` (the lookup failed) renders "Couldn't
  check link status.", so a failed check is never mistaken for a healthy page. The empty-backlinks
  state is not an early return, because a page nothing links to can still link out to a trashed or
  broken target.
- **Decision — the Backlinks tab is unavailable through a share link** (`shareLinkId != null`). It is
  hidden in `PageAccessoriesModal` and the navbar menu item is disabled, because a share link grants
  one page, not the link graph around it. This is UI-only, not a security boundary: the endpoint
  serves guests and share-link visitors alike, filtered to readable sources. Keyed on `shareLinkId`
  because `isSharedUser` is never written (always `false`). Guests who reach the page normally keep
  the tab.

### Batch

The backfill is an online job, not a boot-time data migration: migrate-mongo runs synchronously
at boot before the app serves traffic, so a migration that parses every body would keep the wiki
offline for the whole backfill. Backlinks from pre-existing pages are incomplete until a run
finishes (4.2 requires completeness only after it). Findings and alternatives: research.md,
"Decision: backfill is an online `CronService` job, not a boot-time migrate-mongo migration".

#### PageLinkBackfillCron

**Responsibilities & Constraints**
- Runs as a **self-paced loop**, not a chunk per cron tick. The `CronService` (node-cron) poll only
  starts it: each idle tick tries to claim the job (a start request, a run whose lease has expired,
  or a failed run whose retry is due) and, when it wins, runs the loop until the run completes,
  fails or is stopped. The poll runs only while a run is outstanding (see the Batch / Job
  Contract's Trigger). It reuses the page-bulk-export job's `CronService` base and marker→resume
  skeleton, not its chunk-per-tick shape. Options compared are in research.md.
- **Throttle = a duty cycle over measured time, with rest proportional to work, per page.** Because
  the job shares the single JS thread, the time it holds the thread is the only lever on
  contention with live traffic. After each page the loop rests `restRatio × pageCycleMs`, where
  `pageCycleMs` is the whole page cycle (body read, parse, writes; not the backoffs between
  retries) and `restRatio = (100 − duty) / duty` — the same rule the live drain uses (which charges
  only its extraction time), so the duty is exact over the cycle by construction. A floor on the
  interval between pages additionally bounds the database operation rate (see the Delivery
  decision). The rest is also the yield, so there is no tick budget, no slice limit and no
  zero-length yield. The charge is capped at the drain's `MAX_CHARGED_WORK_MS` (5000 ms), which
  bounds the charge, not the resulting rest. A timer's 1 ms floor makes the duty slightly under
  target on tiny pages, which is the gentle direction. The drain's loop and upsert handler are not
  reused, because the backfill resolves through the in-memory map. A page-denominated chunk was
  never a throttle: extraction cost spans ~700× across bodies.
- **Bounded continuous blocking = one page.** The loop never holds the thread longer than one
  page's parse, plus its writes' synchronous part. The test is event-loop delay (max / p99), not
  duty cycle.
- **Accepted cost to live requests.** While the backfill runs, a request served by the
  instance running it waits for the synchronous part (the parse) of the page cycle in progress,
  if one is; the cycle's database awaits do not hold the thread.
  - At 25% duty about a quarter of arrivals land in a cycle. The wait is a few milliseconds for a
    typical page, about 50 ms for a 30 KB page, about 220 ms for a 200 KB text page, and up to the
    cap's stall (about 0.76 s at 160 KiB) for a table-dense page near the cap.
  - Over a 45k-page run the median read did not rise; the p99 rose from 9 to 153 ms for a page read
    and from 50 to 186 ms for `findBacklinks`, and depends on how much of the run near-cap pages
    take (research.md, performance-run decision). Requests served by other instances are
    unaffected, and the backfill runs only after an admin starts it.
  - This is accepted rather than bounded by a latency target: a relative target such as "p99 at
    most 2× the baseline" is unreachable at any duty that finishes in hours (about 2% duty, 14 h for
    45k pages). The controls are when the admin starts it (quiet hours), the duty (fewer waits,
    longer run) and the cap (a shorter worst wait). Off-thread parsing is the fix that removes the
    cost; it stays deferred.
- **Single-page overshoot — bounded by a body-size cap, checked before parsing.** The per-page
  rest cannot interrupt a parse, so one large body stalls the thread for its whole parse time
  (measured on the live drain's pipeline: ~88 ms at 32.6 KiB, ~1.1 s at 333 KiB — a single stall,
  however low the configured duty). Only a check made **before parsing** bounds it. Parse time is
  linear in size (research.md), so a size cap is that check. The linearity depends on
  `micromark-extension-gfm-table` ≥ 2.1.2, pinned by a workspace override; earlier versions are
  quadratic in table cells and a size cap would not bound them.
  - **The cap** is `backlinks:backfillMaxBodyKiB` (env `BACKLINKS_BACKFILL_MAX_BODY_KIB`),
    **default 160 KiB**. Pass/fail: no single stall over 1 s. Table-dense bodies just under the cap
    stalled 0.76 s at 160 KiB (0.96 s at 192 KiB, 0.99–1.29 s at 256 KiB), about 25% below 1 s on
    the measuring machine and roughly 10–15% once the ±13% run-to-run spread is allowed for. The
    size is measured in UTF-8 bytes of the stored body, so a multi-byte script reaches the cap at
    fewer characters, which errs toward the shorter stall.
  - **The cost: a byte cap also skips long text.** Text costs about 3× less per KiB than
    table-dense bodies through the page cycle, so 160 KiB also skips text pages that would stall for
    only 0.2–0.3 s, and those pages lose their outbound links until their next save or a run over
    skipped pages with the opt-in (4.14). The real share is unknown — no real page-size data was available — so each run counts its skipped pages
    and logs each with its size, and an operator can raise the cap. If the share is meaningful, the
    follow-up is a cost estimate made before parsing from the body's table content.
  - **A skipped page** is logged (page id, size, cap), counted in the run's `skippedPages`, and
    recorded as an `over_cap` entry in `skippedPageEntries`, so the gap is visible and can be closed
    later (see "Skipped pages and the run over them"). Its rows stay as they are until then, or
    until its next save.
  - **Not shared with the live listener.** The save-time listener parses a body because a user
    just saved it, one page per save, the same exposure the page's own rendering already has;
    skipping there would silently drop the links of a page someone is actively editing. The
    backfill instead walks every large page of the wiki unattended in one run, which is where a
    cap pays.
- **Checkpoint cadence and lease** (confirmed by the performance run, where the longest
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
  case unlikely, and the crash case is not handled. The exception is a page parsed with no cap: its
  entry is recorded again right before its parse, so an owner that takes the job over skips it (see
  "Skipped pages and the run over them").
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
  - Its memory cost was measured and is negligible; so the in-memory resolution stays
    (research.md, performance-run decision).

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
  progress marker; body via the page's revision. A run over skipped pages walks its work set's ids
  (`_id: { $in }`) instead of the `updatedAt` range, with the same marker and order. Batches are re-queried rather than read from one
  long-lived cursor, because the rests between pages could outlast the server's idle cursor
  timeout; resuming after the marker then needs nothing extra. The loop walks each batch page by
  page and rests after each page; there is no per-tick chunk.
- **Batched I/O: not adopted.** Each page costs its own body read and its own writes (about 3
  commands). Grouping them would cut commands and round trips, but not the documents read or
  written, nor the oplog volume, and the page-rate floor already bounds the command rate. Revisit if
  the shared cluster's command rate, rather than its document or oplog volume, becomes the
  constraint; batching would still rest after each page's parse.
- Idempotency: unique `{fromPage,toPath}` + upsert; safe to re-run and to resume mid-run (4.3).
- Progress/observability: emit `{ status, processed, runTotal, skippedPages }` as
  `SocketEventName.BacklinksBackfillProgress` over the existing admin Socket.IO channel (as the
  Elasticsearch reindex does), when a run starts or resumes, at each checkpoint and when it ends
  stopped or complete. An emit before the HTTP server attaches is dropped, not an error.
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
  or `failed` with a retry due), a date scope when coverage is already `all`, and a `skipped` scope
  when no entry is recorded, and validates the scope (N a positive integer, the date not in the
  future). If the job document is missing, the endpoints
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
  marker, `processed` and `skippedPages`. A run over skipped pages resolves no cutoff; it fixes its
  work set instead (see "Skipped pages and the run over them"). A job with `runTotal` set is a resume (after Resume, a
  crash, a lapsed lease or a failure) and continues from the marker. So a new start must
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
  functions (`backfill/range.ts`).
- **Progress marker vs. coverage.** The marker (last `_id` processed in the run) says where
  the active run is, resets at the start of each run, and means nothing once the run ends.
  Coverage says what is finished and persists between runs. The marker is an `_id` position and cannot
  define an `updatedAt` range, so it cannot stand in for coverage.
- **Skipped pages and the run over them (4.11–4.15).** A page a run skips stays inside the
  coverage boundary, so no date scope reaches it again. The job document therefore records it, and
  a separate scope walks the recorded pages. Alternatives and measurements: research.md, "Decision:
  record skipped pages and let the admin run over them" and "Decision: an uncapped parse is tried
  once per run, recorded before it starts".
  - **Record.** `skippedPageEntries: { pageId, revisionId, reason, skippedAt }[]`, where
    `revisionId` is the page's revision when it was skipped and `reason` is `over_cap` (the body is
    over the cap) or `failed` (every attempt failed). One entry per page: a later skip replaces it.
    A job document written before the field existed has no array; a missing array reads as empty
    everywhere, the checkpoint's merge included (in an update pipeline `$filter` over a missing
    field yields null, so the merge starts from `[]`). No cap on the array: an entry is about 97
    bytes of BSON, so the 16 MiB document holds about 170k.
  - **Only the running loop writes the entries**, in the same fenced write as the checkpoint and
    the endings: it adds the pages skipped since the last checkpoint and removes those it indexed or
    found done. One run at a time is the only writer, so no update can be lost. Start, Stop and
    Resume never touch the entries, so they survive every later run (unlike `skippedPages`, which a
    new run resets), and the save and delete paths are not changed.
  - **Done entries leave only at the first claim of a run over skipped pages** (besides those that
    run finds done while walking). So the admin settings offer that run while any entry is recorded,
    done or not; otherwise the admin GET would read done entries forever with no way to remove them.
  - **Done rule, applied wherever the entries are read** (the admin GET's count, and the first claim
    of a run over skipped pages): an entry is done when its page no longer exists, no longer matches
    `BACKFILL_PAGE_CONDITION` (trashed or empty), or has a `revision` other than the entry's
    `revisionId` — its body was saved since, and the live listener indexed it with no cap. The
    revision, not `updatedAt`, decides: a rename with `updateMetadata` bumps `updatedAt` and changes
    no body, and a revision id does not depend on instance clocks agreeing. Accepted: a page whose
    live indexing also failed after that save counts as done, and waits for its next save like any
    page the live path gives up on.
  - **The scope** is `{ kind: 'skipped', ignoreSizeCap }`, stored in `requestedScope` and kept by
    Resume. `ignoreSizeCap` exists only on this variant, so no date scope can ask to ignore the cap.
  - **The work set is fixed at the first claim**, like `runCutoff`, so a resume or retry walks the
    same pages. The first claim drops the done entries, then stores `skippedRunStartedAt` (the claim
    time) and, with `ignoreSizeCap`, `skippedRunOverCapUntil` (the `skippedAt` of the 100th oldest
    `over_cap` entry, or of the newest when there are fewer). The set is every `failed` entry with
    `skippedAt < skippedRunStartedAt` plus, with `ignoreSizeCap`, the `over_cap` entries with
    `skippedAt <= skippedRunOverCapUntil`; `runTotal` is its size. A page the run skips again gets a
    new `skippedAt`, so it leaves the set and a resume does not retry it a second time.
  - **An uncapped parse is tried once per run.** With `ignoreSizeCap` the run parses `over_cap` pages
    with no cap. Each can stall the thread for its whole parse (about 2.2–2.7 s for a table-dense
    640 KiB body) and needs about 0.6–0.7 MB of heap per KiB of such a body, so on a small heap it
    can take the process down. The limit of 100 bounds how many such parses one run makes, not how
    long or how large each is. So the walk writes a checkpoint right before the parse that records
    the page's entry again: the new `skippedAt` takes it out of the work set, and an owner that
    takes the run over after a crash skips the page instead of parsing it again. A checkpoint right
    after the parse saves its outcome, so an interruption later in the walk does not leave an
    indexed page recorded.
    - Before the write that records the page, a plain checkpoint acts on a pending Stop (one left
      from before a takeover included), so a Stop never waits for an uncapped parse and the resume
      still walks the page.
    - Accepted: a failed checkpoint after the parse, or a parse that outlasts the lease, leaves an
      indexed page recorded as `over_cap`, to be parsed again by a later opted-in run. The page a
      crash happened on is counted in neither `processed` nor `skippedPages`.
  - **Endings.** A run over skipped pages never changes `coverage`, `coveredSince` or `completedAt`.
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
  `coverage: none`, where 100% would contradict the "not built" line. Whenever an entry is recorded
  and not done: the number of pages not indexed, and of those the `over_cap` ones (which decides
  whether the opt-in is offered), counted by the done rule when the state is read and only while
  `skippedPageEntries` is not empty. After a partial run: the number of
  pages not included, which is the count of pages with `updatedAt < coveredSince`, so the line can
  say "about N older pages are not included". It is **computed when the state is read, not
  stored**, because pages are created and edited all the time and a stored figure would go stale.
  It is counted only while coverage is `partial` (null otherwise), the one state that shows it, so
  the query always has the `updatedAt < coveredSince` bound the `updatedAt` index can narrow; the
  trashed and empty filters cannot (they are `$ne`). No wiki-wide total is counted: no state shows
  one, and with no `updatedAt` bound it would scan every page on every read. Only GET returns
  the not-included and not-indexed counts; the admin settings keep the last ones read until the next
  GET. Start, Stop and Resume answer with the job document their own write returned, without
  them: a count that failed or timed out after the write would turn a request that already took
  effect (and was audited, and claimed) into a 500, and the admin's retry would then be refused
  with 409. The not-included count is approximate and worded that way ("about"): pages edited after a run move out of the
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
  | any rest state above with entries not done | its line as above, except at `coverage: all`, where the "all pages" line is replaced by "completed `<completedAt>`" without claiming every page; plus "N pages are not indexed" | its controls as above (none at `all`), plus Start for skipped pages, with the opt-in "also index pages over the size limit (at most 100 per run)" offered only while an `over_cap` entry is not done; its help text says that the server may pause for a few seconds per large page and may restart where its memory is small, that a quiet time is best, and that pages over the size limit stay unindexed without it |

  Beside Resume (`stopped`, or `failed` with no retry due) the clear control is not offered: it reads
  as housekeeping, but as a new run it would discard the position Resume continues from. It shows
  again once that run completes or is replaced.

  The "N pages are not indexed" line also shows while a run is active or waits to retry (4.12 has no
  condition on the run); only the controls for skipped pages wait for rest. A run over skipped pages
  can be active, stopped or failed at `coverage: all`: the scope picker is then hidden in every row,
  since only skipped pages may be run there (4.8).

  The line stays after completion instead of hiding the whole section, so an admin who comes back can
  tell "finished" from "feature missing". The server enforces the same rules (the start endpoint
  rejects while a run is active, a date scope when coverage is `all`, and a `skipped` scope when no
  entry is recorded); hiding the control is a convenience, not the check.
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
  window or infra-driven start; the load is bounded by each app's own limits (below). N backfills
  running at once cost about N × one app's rates; the overlap estimate, and why no latency backoff
  was added, are in research.md (performance-run decision). Nothing in the job depends on this
  choice: the request and the scope live in the same document either way.
- **Per-app load bound.** The duty cycle alone would not bound DB access if the rest were charged
  by parse time only, since the body read and page-link writes would then be free. Three limits
  apply to a page cycle:
  - **The charged time is the whole page cycle** (body read + parse + writes), not the parse alone,
    so small pages, where DB round trips dominate, are paced by their real cost. The cap on the
    charge stays.
  - **A floor on the interval between pages**, `backlinks:backfillMaxPagesPerSecond`, bounds the
    per-app DB operation rate directly, whatever the parse time (a 1.3 ms page would otherwise be
    processed 100+ times a second). **Default 20 pages/s** (env
    `BACKLINKS_BACKFILL_MAX_PAGES_PER_SECOND`, a positive integer), confirmed by the performance run.
    - A page costs about three commands (body read, upsert, prune): 3.06/page measured, so the
      floor bounds one app at about 60 commands/s and about 2.4 KB of oplog per page.
    - On typical pages the duty binds before the floor: about 1.5 min per 1,000 pages, 65 min for
      45k pages (research.md, performance-run decision). On tiny pages the floor binds.
    - A faster run costs other bounds. A higher floor raises the database rate. A higher duty
      raises the live-request tail: at full speed, page-read p99 rose to 0.9 s.
  - **The duty** (below), unchanged.
  - **Batched I/O**: not adopted; see the Batch / Job Contract.
- **Duty**: the loop runs at `backlinks:backfillDutyCyclePercent` (env
  `BACKLINKS_BACKFILL_DUTY_CYCLE_PERCENT`, default 25, kept after the performance run), operator-tunable so cloud can change it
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
  `runTotal`, the skipped-run fields, the marker and counts, `lastError`, the retry fields, but never
  `skippedPageEntries`) and releases any claim; Resume
  resets the retry fields and clears `lastError`; Stop releases an expired or retry-waiting run's
  claim and retry fields. It is a document and not a config key because completion
  is state the job writes, not a setting an operator edits, and a copy in config could disagree
  with it. The tick reads the document directly from the database, not through
  `configManager`. `complete` is not terminal: the document returns to rest after a run, and a new
  date-scope run may start while coverage is not `all`, a run over skipped pages at any coverage. A completed run clears `lastError`.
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
  - The schedule's length is the cap. The failure write picks the delay on the database, from the
    stored count in the same write, so the count and the retry time cannot disagree.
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
- `PageLink (fromPage → Page._id)` and `(toPage → Page._id | null)`; `toPath: string`. One page has
  many outbound rows; a target has many inbound rows.
- Referential integrity: `fromPage` references a live page (rows are removed when the source is
  permanently deleted; see § PageLink model for what a failed reconcile leaves behind); `toPage` is
  a best-effort cache reconciled on lifecycle events and read resolution. `toPath` has no FK and is
  never rewritten on rename (stays faithful to the body). For permalink rows, `toPath` is
  `/{pageId}` and the `toPage` cache is permanent (the id is stable across rename/move/restore), so
  they satisfy 5.4 with no reconciliation.

### Derived target state (not stored)
Nothing on the write path derives state; the one reader (`findForwardLinkHealth`) settles `broken`
from `toPage == null` and `trashed` with a status condition in the grant-filtered target query it
already has to issue.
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
  // the backfill coverage the panel's notice reads; null when the job read failed
  indexState: IBacklinksIndexState | null;
}
```

## Error Handling

- **Sync failures never break the save.** The listener is decoupled from the save transaction;
  extraction and sync failures are logged with page-id context (no path), retried, and finally
  given up (limits and what is left stale: § PageLink model for deletes, § Live drain: coalescing
  and pacing for upserts).
- **404 for both "missing" and "not readable".** The read endpoint answers `404` if the subject page
  does not exist **or** the viewer cannot read it, so the endpoint is no existence oracle
  (`apps/app/.claude/rules/page-write-action-403-404.md`), and otherwise returns only
  permission-filtered results. The check is load-bearing for forward-link health: a broken row's
  `path` is text from the subject page's body, which "leaks nothing" only because the viewer can
  read that body. Readability is `Page.isAccessiblePageByViewer` — the same answer a page view gets.
- **Other errors**: an invalid or missing `pageId` → 400 via the validator; a DB/resolution failure
  → 500 with a generic message, details logged only.
- **The one exception is the forward-link read**: its failure is logged and answered with 200 and
  `linkTargets: null`, so the secondary read cannot take down the backlinks list. `null` (not `[]`)
  keeps a failed lookup distinguishable from "no problematic links".
- **An unresolved `toPath` is not an error** — it is the `broken` state.

## Test approach and manual verification

**Approach.** Pure logic (extraction, the backfill's range and coverage, pacing, the admin display
mapping) is unit-tested. Anything whose contract is the resulting rows or a query plan is
integration-tested against a real collection. `repointInboundLinks` write semantics are driven
through `reResolveByToPath` against a real collection: the observable contract is the resulting
rows, and asserting the `updateMany` filter instead would spy on the mechanism. So
`repointInboundLinks` has no unit spec of its own, on purpose (the service's forwarding to it is
unit-tested with the static mocked). The backfill's crash, lease and resume cases
compare the full `pagelinks` rows with an uninterrupted all-pages run over the same seed, and each
was mutation-checked against a deliberately broken implementation. What automated tests cannot
catch is listed per requirement in requirements.md.

The two performance procedures below are opt-in tests, not CI tests, and need a real MongoDB.

### Read benchmark (requirement 3.4)

**Why an env-gated integration test**, not a CI test and not a standalone script:
`server/services/page-link-read-perf.integ.ts` is collected by the normal `app-integration` project
but every test is skipped unless `BACKLINKS_PERF` is set, so CI never pays the seed (minutes for
100k pages), while the measurement stays runnable in-tree and reuses the crowi test harness — it
measures the real `findBacklinks`, with no hand-rolled model bootstrap to drift.

How to reproduce:
```
MONGO_URI=mongodb://mongo:27017/growi?replicaSet=rs0 \
  BACKLINKS_PERF=1 pnpm vitest run page-link-read-perf
```
(The harness rewrites the db name to `growi_test_<workerId>`, so the dev `growi` database is never
touched. `BACKLINKS_PERF_PAGES` / `BACKLINKS_PERF_INBOUND` override the scale.) Safe against the
shared devcontainer mongod — the warm runs only read and write their own database. The cold-cache
run is **not**; it needs the separate procedure below.

**Dataset.** 100,001 pages, 205,000 link rows, a hub page with 5,000 inbound sources. Pages carry
the full real field set (`revision`, `creator`, `lastUpdateUser`, `parent`, `seenUsers`, …), a
**427 B average document** against the 384 B seen in a real wiki — document size is what the
FETCH-and-project read pays. Hub sources are mixed so the viewer filter really sifts: 60% public,
10% granted to a group the viewer belongs to, 10% to a group they don't, 10% owned by someone else,
5% owned by the viewer, 5% trashed ⇒ **3,750 of 5,000 visible** (asserted, so this doubles as a
correctness check at scale). The viewer is a member of two real `UserGroup`s, so
`generateGrantCondition` emits its `grantedGroups: {$elemMatch: …}` branch; without groups that
branch is omitted and the query is structurally simpler than a real member's.

**Baselines** (devcontainer MongoDB 8.2.9, wiredTiger, single-node `rs0`, 16 cores / 15.9 GB).
Pass/fail: under ~1 s.

| measurement | 5,000 inbound | 20,000 inbound |
|---|---|---|
| `findBacklinks` (full read path) | **median 128 ms** (min 122 / max 138) | **median 192 ms** (min 168 / max 216) |
| └ `findBacklinkSources` (`distinct` on `{toPage}`) | median 7 ms | median 29 ms |
| └ viewer-filtered `Page` query | median 115 ms | median 150 ms |

Repeated runs land at a 116–130 ms median for the 5,000-inbound case; the max is the noisy figure
because the devcontainer shares its CPU. Read the medians as about an order of magnitude under the
target, not as a figure to regression-test against.

| cold cache: cache vs working set | first read | settled median |
|---|---|---|
| 64 MiB vs 80 MiB (1.25x) | 163 ms | 128 ms |
| 8 MiB vs 155 MiB (19x) | 141 ms | **164 ms** |

What to look at:
- **Where the time goes**: the viewer filter, not the `distinct` — about 90% of the total. It is a
  `_id: {$in: [5k ids]}` fetch plus the grant `$or`, so it scales with the number of sources.
- **Scaling**: 4x the inbound rows costs about 1.5x latency, so the 1 s budget is not at risk until
  a hub reaches roughly 100k inbound sources.
- **Plans** (`explain()`; all index-backed, no COLLSCAN): `distinct` → `FETCH <- IXSCAN` on
  `toPage_1`; viewer filter → `PROJECTION_SIMPLE <- FETCH <- IXSCAN` on `_id_`; the save-path prune
  (`{fromPage, toPath: {$nin}}`) → `FETCH <- IXSCAN` on `fromPage_1_toPath_1`. Why the `distinct`
  is not covered: research.md, "Decision: no `{toPage, fromPage}` compound index".

Cold cache: **Never run the cold-cache test against the shared devcontainer mongod.** It shrinks the cache with
`setParameter: {wiredTigerEngineRuntimeConfig: 'cache_size=…M'}`, which is **process-wide** — the
`growi_test_<workerId>` database isolation that makes the warm runs safe does not apply. The restore
is a `finally`, so it survives a failing assertion but not the process being killed (Ctrl-C, a
vitest timeout kill, the container stopping). Killed mid-run against the shared instance, mongod
keeps the 64 MiB cache until it is restarted, silently slowing every later dev request, integ test,
and benchmark run — including the next run of this very test, which would then report a degraded
baseline as if it were the real number.

So give it a throwaway mongod of its own, and let discarding the container be the restore. The
devcontainer has no `docker` CLI and `mongo` is a sibling compose service, so the container is
started **from the host**, attached to the devcontainer's network so the test can reach it by name:
```
# on the host — network name follows the compose project, so look it up rather than guessing
docker network ls --filter name=default
docker run --rm -d --name mongo-b21-cold --network <that-network> \
  mongo:8.2 --replSet rs0 --bind_ip_all
docker exec mongo-b21-cold mongosh --quiet --eval 'rs.initiate()'
```
```
# in the devcontainer — note the host is mongo-b21-cold, NOT the shared mongo
MONGO_URI=mongodb://mongo-b21-cold:27017/growi?replicaSet=rs0 \
  BACKLINKS_PERF=1 BACKLINKS_PERF_COLD=1 pnpm vitest run page-link-read-perf
```
```
# on the host — this IS the restore: the shrunk cache dies with the container
docker rm -f mongo-b21-cold
```
(`BACKLINKS_PERF_COLD_CACHE_MB` sets the shrunk ceiling, default 64. The throwaway has no data
volume, so seeding 100k pages lands in its container filesystem; lowering `BACKLINKS_PERF_PAGES` is
fine here — the cold conclusion rests on the cache-to-working-set *ratio*, not the absolute scale.)

### Backfill performance run (requirement 4, pacing defaults)

How to reproduce (`/256` pins the 256 KiB cap the recorded runs used; the default is 160 KiB):
```
MONGO_URI=mongodb://mongo:27017/growi?replicaSet=rs0 BACKLINKS_BACKFILL_PERF=1 \
  BACKLINKS_BACKFILL_PERF_RUNS='tiny:10000@defaults/256#0,typical:5000@100/100000/256,typical:45000@defaults/256' \
  pnpm vitest run backfill-perf
```
- **Harness**: `backfill/perf/backfill-perf.exclusive.integ.ts`. It is opt-in, so CI never runs it,
  and writes JSON to the gitignored `apps/app/tmp/backfill-perf/`.
- **The run needs an exclusive mongod**: nothing else may use it while the run is going, because
  the command counts are server-wide.
- **Run spec**: `dataset:pages@pacing[/capKiB][#reads]`. For example, `tiny:300@defaults/192#0` is a
  cap-sweep point and `@25/20` sets duty/floor. Under `NODE_OPTIONS=--max-heap-size=<MB>` the JSON
  records `heapLimitMiB`.
- **Pass/fail** is the criteria table, and the results, assumed body mix and caveats are the
  measurements block, both in research.md, "Decision: backfill pacing defaults and per-app limits
  after the performance run".

## Security Considerations

The data-exposure surfaces are the read endpoint's three reads; each rule is detailed in
§ PageLinkService, Service Interface:
- **Viewed-page gate.** `isPageReadableByViewer` is `Page.isAccessiblePageByViewer(..., true)`, the
  answer a page view gets ("anyone with the link" and empty pages pass). It runs before either read,
  and its failure is the same 404 as a missing page, so the endpoint is no existence oracle.
- **`findBacklinks`** routes the source ids through the shared viewer/grant filter and **never
  returns raw `PageLink` paths**: `toPath` strings could reveal restricted pages' existence, so the
  DTO is built solely from permission-filtered page documents.
- **`findForwardLinkHealth`** routes the target set through the viewer filter, omits a target the
  viewer cannot read, and reports a broken row's own `toPath` only (text from the readable subject
  page's body).
- **`security:disableUserPages` sits outside the grant condition.** The gate and `findBacklinks`
  apply it explicitly; forward health deliberately does not (its targets are all under `/trash`).
- `pageId` is validated as a MongoId; no regex is built from user input for MongoDB.

## Performance & Scalability

- Reads are two indexed queries (`{toPage}` lookup, then the `_id`-`$in` viewer filter); no
  per-request body parsing. Target: <~1s at ≥100k pages (3.4); baselines and procedure in § Test
  approach and manual verification.
- Writes happen off the response path via the event listener; extraction uses a trimmed
  processor (link plugins only) to bound per-save cost (~120–140 ms for a 60 KB body).

### Live drain: coalescing and pacing

Requirement 3.5. Extraction is CPU-bound and runs on the single JS thread, so N saves landing
together would otherwise block the event loop for N × per-parse cost back-to-back. Two scenarios,
one mechanism (why coalescing matters to MongoDB as well: research.md, coalescing decision):
- *Same page, rapid saves* — a `Set<pageId>` coalesces them to one run. Naturally low-pressure: a
  Yjs document is shared, so N co-editors produce **one** `update` event per explicit save, not N,
  and there is no autosave — the event fires only on an explicit save (`updatePage`).
- *Many distinct pages saved at once* — the queue paces itself by **duty cycle over measured
  extraction time**: after each page it rests `elapsed x (100 - duty) / duty`, so its share of the
  event loop holds at `backlinks:dutyCyclePercent` (`BACKLINKS_DUTY_CYCLE_PERCENT`, default 20)
  whatever a page costs. The drain then runs until the queue is empty; there is no per-tick page
  budget. `backlinks:drainIntervalMs` (`BACKLINKS_DRAIN_INTERVAL_MS`) is only the coalescing window
  before a drain starts.
  - **Why not a pages-per-tick budget**: a page is the wrong unit, because extraction cost spans
    ~700x across real bodies — measured 1.6 ms at 0.2 KiB, 8.4 ms at 3.2 KiB, 88 ms at 32.6 KiB,
    1116 ms at 333 KiB. A fixed 3 pages/tick would be a ~2.5% duty cycle for typical pages (a
    10k-page import trailing by ~55 min) while still admitting ~3.3 s of blocking for three large
    ones. Resting in proportion to measured cost makes small pages effectively burst and large
    pages throttle themselves, off one operator knob.
  - **The charge is capped**: the measured time is bounded by `MAX_CHARGED_WORK_MS` (5000) before
    the rest is computed, so the configured duty stays exact for every legitimate measurement and
    one pathological page cannot park the queue indefinitely.
  - **Config validity**: `backlinks:drainIntervalMs` must be a positive integer and
    `backlinks:dutyCyclePercent` an integer in 1-100 (100 means never rest); each value falls back,
    with a warning, to its default when unusable. This matters because a malformed numeric env var
    arrives as `NaN`, and a `NaN` rest is coerced to 0 by `setTimeout`, which would silently disable
    pacing.
  - **Why the measurement is narrow**: only extraction is timed, not the whole upsert. The
    surrounding DB round-trips yield the loop, so charging them would rest the queue for time it
    never occupied. A failure is charged its elapsed time instead, since a throw after a completed
    extraction never reports the cost.
  - **Why no page cap remains**: every page that extracts incurs a proportional rest and awaits its
    own DB reads, so a cap guards nothing and only inserts dead time between chunks (measured ~56%
    of the throughput for small pages, the bulk-import case this exists to speed up).
- The pacing is about spreading work over time (yielding between parses), not parallelism —
  concurrency buys nothing for CPU-bound work on one thread.
- **Trade-off — lag**: the index trails the save by the coalescing window plus the time to drain
  the pages queued ahead of it — each charged extraction costs roughly `charged × 100 / duty` of
  wall-clock (work plus rest), so the lag is bounded by queue depth × per-page cost at the
  configured duty, not by a tick count. A subtree drain (a rename or duplicate near the root) queues its whole
  subtree ahead of unrelated saves. Acceptable, since the listener is already fire-and-forget and
  eventually consistent.
- **Accepted limitations — work the drain loses stays stale until the page's next save.**
  - A page whose upsert fails is retried on a later drain after `RETRY_BACKOFF_MS` (5000 ms), up to
    `MAX_UPSERT_ATTEMPTS` (5); past that the queue gives up and logs it at error. The drain timer
    is shared, so a save arriving during a retry backoff waits for it too.
  - A restart drops the pending set.
  - **A drain whose upsert never settles wedges indexing until restart**: the drain flag stays set,
    and the instance stops indexing. There is no timeout, because a timeout cannot cancel the
    abandoned run — it would race it, and a resurrected stale run would overwrite a newer link set.
  - The backfill does not repair any of these in general: a run walks only
    `runCutoff <= updatedAt < coveredSince` (a date scope is refused at coverage `all`) or the pages
    an earlier run skipped, while a page that
    reached the queue was usually just saved (or, for a duplicate, just created) and so sits inside
    the covered range. The backfill reaches it only while coverage is still `none`.
- **Backfill** is the only bulk-CPU operation. It runs online but on the single JS thread, so its
  per-page rest (duty cycle) and its bounded continuous block (one page) bound latency impact on
  live traffic; the in-memory `{path→_id}` map keeps link resolution CPU-bound, not
  round-trip-bound. Measured duration and load: research.md, performance-run decision.

## Migration Strategy

One index migration, no data migration: `migrations/20260901064500-add-indexes-to-pagelinks.js`
provisions the three `pagelinks` indexes at boot (instant on an empty collection); the only bulk
step is the online throttled backfill job after boot.

- **Why the indexes need a migration at all.** `pagelinks` is Prisma-only — no mongoose schema
  means no `autoIndex` on connect, and nothing in this repo runs `prisma db push`, so
  schema.prisma's `@@index`/`@@unique` declarations describe the indexes but create none. The
  migration is the only thing that creates them in production. `server/models/page-link-indexes.ts`
  repeats the same list for the integration harness (which skips migrations on the default
  in-memory MongoDB); the index-inventory assertion in `page-link-read-perf.integ.ts` fails on any
  drift between the two. The migration repeats the list rather than importing it, because a
  migration is an immutable snapshot.
- **Removing an index needs its own migration** with an explicit `dropIndex`: `createIndex` adds,
  it never removes.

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

- **No boot downtime**: the index migration on the empty `pagelinks` collection is effectively
  instant. The wiki is online throughout the backfill; pre-existing backlinks fill in
  progressively. Measured duration: research.md ("Decision: backfill pacing defaults and per-app
  limits after the performance run").
- Rollback: stop the job and drop the `PageLink` collection (indexes go with it). Recovery from a
  crash = resume from the progress marker; idempotent upserts make partial progress safe.

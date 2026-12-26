# Implementation Plan

Tasks are grouped by story (B1–B5). B1 is the foundation; B2–B5 each depend only on B1.
Rationale, decisions and measurements live in design.md and research.md, not here.

---

## Story B1 — See which pages link here (all link forms, permission-filtered)

The `pagelinks` collection, extractor, live create/update sync, permission-filtered read, API and panel; all link forms ship together.

- [x] B1.1 Define backlinks interfaces and shared types
  - Declares the `IPageLink` edge shape and the `IBacklink` DTO, importable by server and client (the outgoing-health types arrive with B5.1 and B5.4).
  - _Requirements: 1.8_

- [x] B1.2 Implement the PageLink model with indexes and the B1 statics
  - `pagelinks` is a Prisma-only model (`Prisma.defineExtension` in `server/models/page-link.ts`) with the outbound-replace and backlink-source methods; its three indexes (unique `{fromPage, toPath}`, `{toPage}`, `{toPath}`) are created by a migrate-mongo migration.
  - _Requirements: 1.5, 3.4_
  - _Depends: B1.1_

- [x] B1.3 Implement internal-link extraction from a page body — all link forms
  - A pure `extractInternalLinkPaths` returns the deduplicated internal page paths of a Markdown body for every link form (Markdown, wiki-link, raw HTML anchor, permalink, same-host absolute URL), reusing the renderer's link plugins and dropping the page's own-path self-link.
  - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 1.9, 1.10, 1.11_
  - _Boundary: extractInternalLinkPaths_
  - _Depends: B1.1 (independent of B1.2)_

- [x] B1.4 Implement target-page resolution — direct path + permalink only
  - `resolveToPageIds` resolves a permalink by id and any other path by direct path lookup (redirect-following is added in B4.1).
  - _Requirements: 1.9_
  - _Boundary: resolveToPageIds_
  - _Depends: B1.1 (independent of B1.2, B1.3)_

- [x] B1.5 Implement the index synchronization operations — replace-outbound + self-drop only
  - `syncOutboundLinks` idempotently replaces a source page's outbound rows and drops any row that resolves back to the source itself.
  - _Requirements: 1.6, 3.1, 3.2_
  - _Boundary: page-link-sync, PageLink_
  - _Depends: B1.2, B1.3, B1.4_

- [x] B1.6 Implement the create/update lifecycle handlers in the backlinks service
  - `PageLinkService`'s upsert handler extracts a page's latest body with the configured site URL and syncs its outbound rows, tolerating a missing or empty body.
  - _Requirements: 1.10, 1.11, 3.1, 3.2_
  - _Boundary: PageLinkService_
  - _Depends: B1.5_

- [x] B1.7 Implement the permission-filtered read query — findBacklinks only
  - `findBacklinks` returns the readable, non-trashed source pages linking to a page as `IBacklink`s, filtered through the shared viewer/grant condition.
  - _Requirements: 1.1, 2.1, 2.2, 2.3, 2.4_
  - _Boundary: PageLinkService_
  - _Depends: B1.2_

- [x] B1.8 Add the backlinks read endpoint
  - An authenticated apiv3 GET returns the permission-filtered backlinks for a page id: 400 for an invalid id, one 404 for a missing or unreadable page.
  - _Requirements: 1.1, 2.1, 6.4_
  - _Boundary: getBacklinksHandlerFactory (routes/backlinks.ts)_
  - _Depends: B1.7_

- [x] B1.9 Add the client data hook
  - `useSWRxBacklinks` fetches the endpoint keyed by page id and revalidates when it changes.
  - _Requirements: 1.1_
  - _Boundary: useSWRxBacklinks_
  - _Depends: B1.8_

- [x] B1.10 Build the backlink list-item component — title + path only
  - `BacklinkListItem` renders a linked page's title and path with the existing page-path label.
  - _Requirements: 1.8_
  - _Boundary: BacklinkListItem_
  - _Depends: B1.1_

- [x] B1.11 Build the backlinks panel — incoming list + empty state
  - `BacklinksPanel` lists incoming links from the hook and shows an explicit empty state.
  - _Requirements: 1.1, 1.7, 1.8_
  - _Boundary: BacklinksPanel_
  - _Depends: B1.9, B1.10_

- [x] B1.12 Subscribe the service to create/update lifecycle events
  - The backlinks service is created at server setup and subscribes to `create`, `update` and `revert`, without modifying `PageService`.
  - _Requirements: 3.1, 3.2_
  - _Boundary: crowi setup, PageLinkService_
  - _Depends: B1.6_

- [x] B1.13 Register the backlinks endpoint
  - The read route is registered in the apiv3 router.
  - _Requirements: 1.1_
  - _Boundary: apiv3 router_
  - _Depends: B1.8 (independent of B1.12)_

- [x] B1.14 Add the Backlinks tab to the page accessories UI
  - A Backlinks tab in the page accessories renders the panel; it is hidden for share-link views.
  - _Requirements: 1.1_
  - _Boundary: PageAccessoriesModal_
  - _Depends: B1.11_

- [x] B1.15 Integration tests (B1 slice)
  - Integration tests drive real create/update calls through the wired service: backlinks are added and removed, unreadable sources are excluded, grant changes show on re-read, a repeated source is listed once, and a self-permalink is excluded.
  - _Requirements: 1.6, 2.1, 2.2, 2.3, 2.4, 3.1, 3.2_
  - _Depends: B1.12, B1.13_

- [x] B1.16 E2E test for the backlinks panel (B1 slice)
  - A Playwright test checks the Backlinks tab's populated list (title + path) and its empty state.
  - _Requirements: 1.1, 1.7, 1.8_
  - _Depends: B1.14_

---

## Story B2 — Backlinks at scale (read-path perf + write-path burst control)

A read-path benchmark (B2.1) and write-path burst control (B2.2), independent of each other.

- [x] B2.1 Performance check for backlinks retrieval at scale (read-path)
  - An env-gated benchmark (`page-link-read-perf.integ.ts`) measures the full `findBacklinks` read for a hub page on ~100k pages, with query plans; the target is met with no index change (design.md, "Read benchmark").
  - _Requirements: 3.4_
  - _Depends: B1.12, B1.13_

- [x] B2.2 Coalesce and pace live extraction (write-path burst control)
  - `create`/`update` enqueue page ids on `PageLinkUpsertQueue`, whose drain re-reads each page, declines a now-deleted one, rests by a duty cycle over measured extraction time, and retries a failed upsert up to `MAX_UPSERT_ATTEMPTS` (design.md, "Live drain: coalescing and pacing").
  - _Requirements: 3.5_
  - _Boundary: PageLinkService_
  - _Depends: B1.6, B1.12_

---

## Story B3 — Backfill of pre-existing pages

An online, admin-started, throttled and resumable backfill of the pages that existed before the feature.

- [x] B3.1 Add the backfill job state model
  - A single `PageLinkBackfillJob` document holds the run's status, scope, cutoff, coverage, progress marker, counts and a leased atomic claim; a boot upsert creates it idle without resetting existing fields.
  - _Requirements: 4.3, 4.4, 4.7, 4.8_
  - _Boundary: PageLinkBackfillJob_
  - _Depends: B1.2_

- [x] B3.2 Implement the throttled, resumable backfill job
  - `PageLinkBackfillCron` walks the run's `updatedAt` range in `_id` order one page at a time, resolving through an in-memory path→id map, resting in proportion to each page cycle under a page-rate floor, checkpointing and honoring Stop; `backfill/range.ts` computes the range and the resulting coverage.
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 4.9_
  - _Boundary: PageLinkBackfillCron, backfill-range_
  - _Depends: B3.1, B1.3, B1.2_

- [x] B3.3 Register the backfill job and start it from a request
  - The backfill poll runs only while a run is outstanding (requested, running, or failed with a retry due) and stops itself otherwise; a request can trigger an immediate claim; a failed run retries after 5, 15 and 30 minutes.
  - _Requirements: 4.1, 4.5_
  - _Boundary: crowi setup, PageLinkService, PageLinkBackfillCron, PageLinkBackfillJob_
  - _Depends: B3.2, B1.12_

- [x] B3.4 Backfill tests
  - Integration tests cover backfill correctness (live-path equivalence, resume, exclusive claim, lease takeover, a bounded run then a full one, stop and resume); an opt-in harness measures duration, event-loop stalls, database load, live-read latency and memory (design.md, "Backfill performance run").
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.7, 4.9_
  - _Depends: B3.2_

- [x] B3.5 Re-extract the pages a recursive duplicate copies or a rename moves
  - `PageLinkService` subscribes to `rename`, `updateMany` and a new `copyDescendants` event and enqueues the ids each carries; the duplicate module emits `copyDescendants` right after each batch's insert, and the rename emits `updateMany` before the redirect insert.
  - _Requirements: 3.1, 3.2_
  - _Boundary: PageService (the duplicate module's `copyDescendants` event, the order of the rename's `updateMany` emit), PageLinkService_
  - _Depends: B1.12_

- [x] B3.6 Add the admin start, state, stop and resume endpoints
  - Admin-only apiv3 routes read the job state and start (with a scope), stop and resume a run, validating the scope, refusing a start while a run is active or coverage is `all`, and recording audit activity.
  - _Requirements: 4.5, 4.6, 4.8, 4.9, 4.10_
  - _Boundary: backlinks-backfill-admin routes_
  - _Depends: B3.1, B3.3_

- [x] B3.7 Add the admin settings section and the panel's partial-index state
  - An admin settings section shows the job's states, a scope picker and live progress; the backlinks panel shows a partial-index notice while coverage is not `all`.
  - _Requirements: 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10_
  - _Boundary: BacklinksBackfillAdmin, BacklinksPanel_
  - _Depends: B3.6, B1.11_

- [x] B3.8 Record skipped pages and run over them
  - The job document records each skipped page with its revision and reason across runs, and a `skipped` scope walks the recorded pages at any coverage, with an opt-in to ignore the size cap for the 100 oldest over-cap pages (design.md, "Skipped pages and the run over them").
  - _Requirements: 4.11, 4.13, 4.14, 4.15_
  - _Boundary: PageLinkBackfillJob model, backfill run / page / skipped-pages_
  - _Depends: B3.7_

- [x] B3.9 Accept the run over skipped pages in the admin endpoints
  - POST start accepts the `skipped` scope, refused while a run is active or when no entry is recorded; GET adds the counts of pages not indexed and of the over-cap ones among them.
  - _Requirements: 4.12, 4.13_
  - _Boundary: backlinks-backfill-admin routes, admin-commands, admin-state, PageLinkBackfillJob model (`requestStart`: both refusals in its atomic filter, `coverage` not `all` only for the date kinds and the entries not empty for `skipped`)_
  - _Depends: B3.8_

- [x] B3.10 Show the not-indexed pages and the run over them in the admin settings
  - The admin settings show how many pages are not indexed and offer Start for skipped pages with the size-limit opt-in, or clearing the records once every recorded page is done and no run can be resumed.
  - _Requirements: 4.8, 4.12, 4.13, 4.14_
  - _Boundary: BacklinksBackfillAdmin_
  - _Depends: B3.9_

- [x] B3.11 Parse each `over_cap` page of an opted-in run at most once
  - The walk checkpoints right before an uncapped parse, recording the page's entry again, and right after it, so a run taken over after a crash skips that page.
  - _Requirements: 4.14_
  - _Boundary: backfill walk / page / run-plan_
  - _Depends: B3.8_

---

## Story B4 — Link integrity across rename / move

Inbound links survive a target's rename/move through redirect-following resolution and re-resolve-by-path.

- [x] B4.1 Add redirect-chain following to resolveToPageIds
  - `resolveToPageIds` follows the redirect chain for every non-permalink path, letting a redirect outrank a live page as page view does, through a shared `PageRedirect.retrievePageRedirectEndpointsBatch` static with a caller-supplied depth cap.
  - _Requirements: 1.9, 5.1, 5.2, 5.3, 5.4_
  - _Boundary: resolveToPageIds, PageRedirect (batch static)_
  - _Depends: B1.4_

- [x] B4.2 Implement the re-resolve-by-path sync operation
  - `reResolveByToPath` repoints the `toPage` of inbound rows whose `toPath` is the given path or redirects to it, letting `resolveToPageIds` decide where each row lands.
  - _Requirements: 5.1, 5.2_
  - _Boundary: page-link-sync, PageLink_
  - _Depends: B1.2, B4.1_

- [x] B4.3 Wire re-resolve into the create handler
  - The upsert path calls `reResolveByToPath(page.path)` after syncing outbound rows, so links naming a path are corrected when a page appears at it.
  - _Requirements: 5.1, 5.2_
  - _Boundary: PageLinkService_
  - _Depends: B4.2, B1.6_

- [x] B4.4 Integration tests (rename/move)
  - Integration tests drive real renames and show that path-based and permalink backlinks keep resolving across the target's rename and a descendant move, with the source's row unchanged.
  - _Requirements: 1.9, 5.1, 5.2, 5.4_
  - _Depends: B4.3, B1.12_

- [x] B4.5 Bound how many chains one redirect lookup walks
  - `retrievePageRedirectEndpointsBatch` dedupes `fromPaths` and runs one aggregation per chunk of `FROM_PATHS_CHUNK_SIZE`, so a page with many links stays within `$graphLookup`'s memory limit.
  - _Requirements: 5.1, 5.2_
  - _Boundary: PageRedirect (batch static)_
  - _Depends: B4.1_

---

## Story B5 — Broken / trashed link handling on deletion

The delete-family reconcile, derived target state, the forward-link-health read and its UI.

B5.9 sits after B5.4 (its dependency position); B5.5–B5.8 keep their numbers because `_Depends:` lines and test files cite them.

- [x] B5.1 Add the delete-side model primitive and target-state derivation
  - The `pagelinks` extension's `removeLinksForPages(pageIds)` deletes the pages' outbound rows and nulls the inbound `toPage` caches pointing at them; `LinkTargetState` is declared in `interfaces/backlink.ts`.
  - _Requirements: 6.1, 6.2, 6.3_
  - _Boundary: pagelinks Prisma extension (page-link.ts), interfaces/backlink.ts_
  - _Depends: B1.2_

- [x] B5.2 Implement the reconcile-deleted sync operation
  - `reconcileDeletedPages` leaves a page that still exists (such as a trashed one) alone and calls `removeLinksForPages` for a gone one, once per payload.
  - _Requirements: 3.3, 3.5, 6.1, 6.2_
  - _Boundary: page-link-sync_
  - _Depends: B5.1_

- [x] B5.3 Implement the delete-family lifecycle handlers
  - One `handlePagesDelete` abandons pending upserts for the deleted ids, then reconciles them in chunks of `BULK_REINDEX_SIZE`, retrying a failed chunk before logging it.
  - _Requirements: 3.3, 6.1, 6.2_
  - _Boundary: PageLinkService_
  - _Depends: B5.2, B1.6_

- [x] B5.4 Implement the forward-link-health read query
  - `findForwardLinkHealth` reports a page's outgoing links whose target is trashed or broken as `ILinkTarget`s (declared here, `pageId` nullable), grant-filtering trashed targets in one query and omitting unreadable targets and transient self rows.
  - _Requirements: 5.3, 6.1, 6.2, 6.3, 6.4, 2.1_
  - _Boundary: find-forward-link-health.ts, PageLinkService, interfaces/backlink.ts_
  - _Depends: B5.1, B1.7_

- [x] B5.9 Expose forward-link health over the API and the client hook
  - `GET /_api/v3/page/backlinks` also returns `linkTargets` (`null` when the forward lookup fails), read concurrently with the backlinks, and `useSWRxBacklinks` returns the whole response.
  - _Requirements: 1.1, 2.1, 6.4_
  - _Boundary: getBacklinksHandlerFactory (routes/backlinks.ts), useSWRxBacklinks, interfaces/backlink.ts_
  - _Depends: B5.4_

- [x] B5.5 Add the target-state badge to the list-item
  - `BacklinkListItem` shows a trashed/broken badge and renders a broken row's path unlinked.
  - _Requirements: 6.4_
  - _Boundary: BacklinkListItem_
  - _Depends: B1.10_

- [x] B5.6 Add the forward-health section to the panel
  - `BacklinksPanel` adds an "outgoing links needing attention" section from `linkTargets`, and says "Couldn't check link status." when it is `null`.
  - _Requirements: 6.4_
  - _Boundary: BacklinksPanel_
  - _Depends: B5.9, B5.5, B1.11_

- [x] B5.7 Subscribe the delete-family lifecycle events
  - The service also subscribes `delete`, `deleteCompletely` and `syncDescendantsDelete` to the delete handler, with each event's payload shape pinned by a spec.
  - _Requirements: 3.3, 6.1, 6.2_
  - _Boundary: crowi setup, PageLinkService_
  - _Depends: B5.3, B1.12_

- [x] B5.8 Integration + E2E tests (delete/broken states)
  - Integration and Playwright tests drive real trash, permanent delete and restore: a deleted source drops out, and a target reads trashed, broken, or normal again after restore.
  - _Requirements: 3.3, 6.1, 6.2, 6.3, 6.4_
  - _Depends: B5.7, B5.6_

# Implementation Plan

> **Organized by story, not by architectural layer.** The five stories (B1–B5) are vertical,
> shippable slices; this plan is sequenced so each story is a **contiguous block** you can build and
> verify end-to-end before starting the next — no skipping around. B1 carries the shared foundation
> (model, indexes, extractor, service, read path, panel) because the first vertical slice always
> carries the walking skeleton; B2–B5 graft onto it.
>
> **Where a capability was split across stories**, the task notes call it out explicitly:
> `resolveToPageIds`, the sync ops, the lifecycle handlers, the read queries, `BacklinkListItem`,
> `BacklinksPanel`, and the event subscription each get their B1 half here and their B4/B5 half in
> the later story.
>
> **Manual-implementation guide.** This plan is written to be worked by hand as a checklist (not via
> `/kiro-impl`). Each task states what to build, a **Done when** acceptance line, the requirements it
> satisfies, the **Boundary** (the symbol/module it lands in — see design.md § File Structure Plan),
> and its dependencies. Tasks with no dependency between them can be done in any order.
>
> **Story independence:** B2 (scale — read-path perf + write-path burst control), B3 (backfill),
> B4 (rename/move), and B5 (delete/broken) are all independent of one another — each depends only on
> B1. Do them in whatever order you like after B1.

---

## Story B1 — See which pages link here (all link forms, permission-filtered)

**Nature:** Foundation. Introduces the `PageLink` collection, the extractor, the live create/edit
sync, the permission-filtered read, the API, and the panel. All five link forms (Markdown, wiki-link,
raw HTML anchor, permalink `/{id}`, same-host absolute URL) ship together — the design builds
extraction and resolution for all of them as one unit; there is no separable "naive query" or
"wiki-links later" stage. Lifecycle coverage is **create/update only**.

- [x] B1.1 Define backlinks interfaces and shared types
  - Define the `IPageLink` edge shape (`fromPage`, `toPath`, `toPage`) and the incoming-backlinks DTO
    `IBacklink` (page id + path; always healthy)
  - **B1 scope: the outgoing-health types are deferred to B5.** `ILinkTarget` (page id + path +
    required target state) and the `LinkTargetState` union (`normal` / `trashed` / `broken`) are
    declared by the tasks that first produce them — the union in **B5.1** (with its derivation helper)
    and the DTO in **B5.4** (with the forward-health read). The design's DTO section (§ Data Models)
    remains the target shape. _Revised from the original plan, which declared both up front in B1.1;
    B1 shipped without them, and introducing a type in the story that produces it keeps the type and
    its only producer in one reviewable change._
  - Done when the types compile and are importable by both server and client code
  - _Requirements: 1.8_

- [x] B1.2 Implement the PageLink model with indexes and the B1 statics
  - Create the Mongoose model following the `PageTagRelation` precedent (`getOrCreateModel`)
  - Declare indexes `{fromPage}`, `{toPath}`, `{toPage}` and the **unique** `{fromPage, toPath}`
    index that enforces "one source listed once"
  - `PageLink` is a **new** collection, so the four indexes are created from these schema
    declarations by Mongoose `autoIndex` at model registration — no migrate-mongo migration is
    needed (same as the `PageTagRelation` precedent, whose unique compound index is schema-declared
    with no migration). A migration would only be required to *drop/alter* an index later.
  - Implement the two statics B1 needs: replace-outbound and find-backlink-sources. You may declare
    the typed signatures for re-resolve-by-path (implemented in B4) and reconcile-deleted
    (implemented in B5) now, but do not implement them here
  - Done when the model registers, its indexes exist, and a unit test confirms the unique index
    rejects a duplicate `{fromPage, toPath}` insert
  - **Superseded after this task shipped (do not act on the Mongoose text above).** `pagelinks` was
    moved to a **Prisma-only** model — `Prisma.defineExtension` in `server/models/page-link.ts`, no
    mongoose schema, no `getOrCreateModel`. Consequently the "no migrate-mongo migration is needed"
    claim is now false: `prisma db push` is never run, so the indexes are provisioned by
    `migrations/20260901064500-add-indexes-to-pagelinks.js`, and `server/models/page-link-indexes.ts`
    repeats the list for the integ harness (which skips migrations on in-memory MongoDB). Three
    indexes exist, not four — unique `fromPage_1_toPath_1`, `toPage_1`, `toPath_1`; there is no
    standalone `fromPage_1` (the compound's prefix serves it). See design.md § PageLink model
    (State Management) for the current contract, and B5.1 for what this means for reconcile
  - _Requirements: 1.5, 3.4_
  - _Depends: B1.1_

- [x] B1.3 Implement internal-link extraction from a page body — all link forms
  - Build a pure function that takes a Markdown body, the page's path, and the wiki's site URL, and
    returns a deduplicated list of resolved internal page paths, reusing the existing remark/rehype
    link plugins (pukiwiki + relative-links) in a trimmed server processor
  - Recognize standard Markdown, wiki-link (`[[alias>/path]]`), and raw-HTML anchors; classify
    scheme-bearing absolute URLs by host (same host as the configured site URL → keep its path
    component; different host → external; site URL unset → no absolute URL is internal); exclude
    in-page `#` anchors and links inside code spans/blocks; strip query/anchor; normalize paths;
    gate on `isCreatablePage`; pass page-permalink (`/{id}`) targets through unchanged; drop the
    page's own-**path** self-link only (a link to the page's own permalink cannot be detected here —
    the extractor has no page `_id` — and is dropped later at sync, task B1.5)
  - Done when unit tests cover each link form and each exclusion rule, plus a same-host absolute URL
    kept as its path, a different-host URL and a (site-URL-unset) absolute URL both excluded, and a
    permalink returned verbatim; the deduped result excludes the page's own-path self-link
  - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 1.9, 1.10, 1.11_
  - _Boundary: extractInternalLinkPaths_
  - _Depends: B1.1 (independent of B1.2)_

- [x] B1.4 Implement target-page resolution — direct path + permalink only
  - Build the live-path resolver: a **permalink** path (`/{id}`) resolves directly to that page id
    with no path lookup or redirect-following; otherwise a path resolves by direct path lookup, else
    null. A permalink to a non-existent id also resolves to null
  - **B1 scope: no redirect-chain following.** Following the redirect chain to its endpoint (for
    renamed/moved targets, multi-hop A→B→C) is deferred to **B4.1**. In B1, a link to a page that has
    since moved resolves to null until B4 is built — acceptable for the create/update-only slice
  - Done when unit tests cover a direct path hit, a permalink resolving by id, and both null cases
    (no page at path; no page with that id)
  - _Requirements: 1.9_
  - _Boundary: resolveToPageIds_
  - _Depends: B1.1 (independent of B1.2, B1.3)_

- [x] B1.5 Implement the index synchronization operations — replace-outbound + self-drop only
  - Implement the row operation on top of the model: replace a source page's outbound rows from a
    freshly extracted+resolved set, **dropping any resolved row whose target is the source page
    itself** (covers a page linking to its own permalink, and any alias that resolves back to the
    source — the self-permalink half of 1.6)
  - **B1 scope:** skip reconcile-deleted (B5.2) and re-resolve-by-path (B4.2)
  - Done when unit tests show replacing outbound rows is idempotent and excludes a self-permalink row
  - _Requirements: 1.6, 3.1, 3.2_
  - _Boundary: page-link-sync, PageLink_
  - _Depends: B1.2, B1.3, B1.4_

- [x] B1.6 Implement the create/update lifecycle handlers in the backlinks service
  - Implement the service handlers for create and update: re-extract the body and replace the source
    page's outbound rows via B1.5. The service reads the configured site URL and passes it into
    extraction (so same-wiki absolute URLs are recognized), keeping the extractor itself config-free.
    Read the body from the latest revision when the event payload lacks it
  - Handlers are idempotent and tolerate missing/empty bodies
  - **B1 scope:** create does **not** re-resolve inbound matches here — repointing stale caches when
    a page appears at a previously-occupied path is deferred to **B4.3**. Skip the delete-family
    handlers (B5.3)
  - Done when unit tests invoke the create and update handlers with a fake event payload and assert
    the resulting row changes (created/replaced), including a same-wiki absolute link recorded as an
    internal row
  - _Requirements: 1.10, 1.11, 3.1, 3.2_
  - _Boundary: PageLinkService_
  - _Depends: B1.5_

- [x] B1.7 Implement the permission-filtered read query — findBacklinks only
  - Implement `findBacklinks` (sources pointing at a page, filtered to readable, non-trashed pages
    via the shared viewer/grant filter, mapped to `IBacklink`)
  - Never return unfiltered paths; any count is derived only from the filtered set
  - **B1 scope:** skip `findForwardLinkHealth` (B5.4)
  - Done when integration tests show restricted source pages are omitted from results, and the query
    returns the readable, non-trashed sources as `IBacklink` DTOs
  - _Requirements: 1.1, 2.1, 2.2, 2.3, 2.4_
  - _Boundary: PageLinkService_
  - _Depends: B1.2_

- [x] B1.8 Add the backlinks read endpoint
  - Add an authenticated apiv3 GET route that validates a page id, resolves the viewer from the
    request, and returns the permission-filtered backlinks for that page
  - Done when the endpoint returns backlinks for a readable page, 400 for an invalid id, and 404
    for a page the viewer cannot read or that does not exist (one status for both — see
    `apps/app/.claude/rules/page-write-action-403-404.md`), delegating filtering to the service
  - _Requirements: 1.1, 2.1, 6.4_
  - _Boundary: getBacklinksHandlerFactory (routes/backlinks.ts)_
  - _Depends: B1.7_

- [x] B1.9 Add the client data hook
  - Add an SWR hook keyed by page id (and guest state) that fetches from the backlinks endpoint and
    returns the backlink list
  - Done when the hook returns data for a page and revalidates when the page id changes
  - _Requirements: 1.1_
  - _Boundary: useSWRxBacklinks_
  - _Depends: B1.8_

- [x] B1.10 Build the backlink list-item component — title + path only
  - Build a presentational row showing a linked page's title and path (reusing existing page-path
    label components)
  - **B1 scope:** skip the trashed/broken target-state badge (B5.5)
  - Done when the component renders title + path for a normal link
  - _Requirements: 1.8_
  - _Boundary: BacklinkListItem_
  - _Depends: B1.1_

- [x] B1.11 Build the backlinks panel — incoming list + empty state
  - Build the panel that lists incoming links via the hook and renders an explicit empty state when
    there are none
  - **B1 scope:** skip the secondary "outgoing links needing attention" forward-health section (B5.6)
  - Done when the panel shows the backlink list and the empty state when there are no backlinks
  - _Requirements: 1.1, 1.7, 1.8_
  - _Boundary: BacklinksPanel_
  - _Depends: B1.9, B1.10_

- [x] B1.12 Subscribe the service to create/update lifecycle events
  - Instantiate and initialize the backlinks service in the server setup phase (mirroring the search
    service), subscribing its handlers to create/update only; do not modify the page service
  - **B1 scope:** skip the delete-family subscriptions (delete/deleteCompletely/
    syncDescendantsDelete) — B5.7. The service also subscribes `revert` (restore), which re-enqueues
    an upsert of the restored page (`page-link-service.ts`; unit-covered in `page-link-service.spec.ts`,
    integration-covered in `page-link-delete-lifecycle.integ.ts`)
  - B3.5 extends this subscription with `rename`, `updateMany` and `copyDescendants`, adds the
    `copyDescendants` emit to the duplicate module, and moves the rename's `updateMany` emit before
    the redirect insert: the page-service changes of this feature
  - Done when creating and editing a page through the app changes `PageLink` rows accordingly
    (verified by B1.15's lifecycle integration test)
  - _Requirements: 3.1, 3.2_
  - _Boundary: crowi setup, PageLinkService_
  - _Depends: B1.6_

- [x] B1.13 Register the backlinks endpoint
  - Register the read route in the apiv3 router
  - Done when the endpoint is reachable over HTTP and returns backlinks for a seeded page
  - _Requirements: 1.1_
  - _Boundary: apiv3 router_
  - _Depends: B1.8 (independent of B1.12)_

- [x] B1.14 Add the Backlinks tab to the page accessories UI
  - Add a Backlinks entry to the page-accessories tab mapping that renders the panel
  - The tab is hidden in `PageAccessoriesModal` and the navbar entry that opens it is disabled for
    share-link views (`shareLinkId != null`); covered in `PageAccessoriesModal.spec.tsx`
  - Done when opening the tab on a page displays the backlinks panel
  - _Requirements: 1.1_
  - _Boundary: PageAccessoriesModal_
  - _Depends: B1.11_

- [x] B1.15 Integration tests (B1 slice)
  - Cover: create/update add and remove backlinks; backlinks exclude pages the viewer cannot read and
    reflect grant changes; a source linking B→A more than once is listed once; a page linking to its
    own permalink is excluded from its own backlinks
  - **B1 scope:** skip rename/move (B4.4) and trash/delete/restore (B5.8) scenarios
  - Done when these scenarios pass against the wired service through real create/update lifecycle calls
  - _Requirements: 1.6, 2.1, 2.2, 2.3, 2.4, 3.1, 3.2_
  - _Depends: B1.12, B1.13_

- [x] B1.16 E2E test for the backlinks panel (B1 slice)
  - Verify the Backlinks tab lists linking pages with title + path, and shows the empty state when
    none exist
  - **B1 scope:** skip trashed/deleted-target-indicator assertions (B5.8)
  - Done when the E2E flow passes for the populated and empty cases
  - _Requirements: 1.1, 1.7, 1.8_
  - _Depends: B1.14_

---

## Story B2 — Backlinks at scale (read-path perf + write-path burst control)

**Nature:** Two independent slices cleaved along the read/write seam, each depending only on B1:
**B2.1** is a read-path validation — a pure benchmark proving the `{toPage}` index and viewer filter
return backlinks in interactive time on a static ~100k-page dataset (no production code change
expected). **B2.2** is a write-path production change — grafting an in-process coalescing + pacing
queue onto the B1 walking-skeleton listener so bursts of saves don't storm MongoDB or block live
reads. Read-side query latency is independent of write pacing, so the two share no dependency.

**Recommended sequence: B2.2 before B2.1.** B2.2 ships real production behavior that protects the
write path today; B2.1 is a read-only benchmark on static data that can run at any time and mainly
confirms B1's index choice. (Not a hard dependency — either order is correct.)

- [x] B2.1 Performance check for backlinks retrieval at scale (read-path)
  - A measurement exercise, not a feature build: prove Req 3.4's target and locate any bottleneck
    while it is still a cheap, pre-merge index fix. Pure read benchmark on a statically seeded
    dataset — independent of B2.2's write pacing.
  - **Seed** ~100k pages with realistic internal linking, deliberately including a **heavily-linked
    hub page** (thousands of inbound sources) — the worst case for the read path and the page you
    actually measure. Use a throwaway/fixture seeding script, **not** the B3 backfill job.
  - **Confirm the indexes exist** on the seeded collection (created by B1.2 `autoIndex`) — a check,
    not new work. The collection carries three, provisioned by `migrations/20260901064500-add-indexes-to-pagelinks.js`
    (`pagelinks` is Prisma-only): the unique `fromPage_1_toPath_1` compound, `toPage_1` (what this
    benchmark exercises, via `findBacklinkSources`), and `toPath_1` (serves the B4 query that looks
    rows up by target path). A standalone `{fromPage}` index is deliberately absent — it is the
    compound's prefix. (When this benchmark was measured the collection carried only the first two;
    the `toPath_1` index arrived with B4.)
  - **Measure the real read path** for the hub page **as a viewer**: the full `findBacklinks` →
    `findBacklinkSources` (`distinct` on `{toPage}`) → permission/viewer filter path, not the raw
    Mongo query alone. Confirm it returns in interactive time (<~1s).
  - **Inspect the query plan** (`explain()`) on the `distinct` and the viewer-filter query to confirm
    they use an index rather than collection-scanning — this is what tells you *why* the number is
    what it is, and *where* to fix it if it is slow.
  - **Confirm the no-rescan guarantee** by inspection/a targeted check: a single create/edit rewrites
    only that page's rows (the `replaceOutboundLinks` writes) and never walks all pages.
  - If the target is missed, the `explain()` output points at the fix (usually a missing/compound
    index or a filter restructure); that fix — an index/query change only — is then part of this task.
  - **Decision made:** an env-gated integ test, not a CI test and not a standalone script —
    `server/services/page-link-read-perf.integ.ts`. It is collected by the normal
    `app-integration` project but every test is skipped unless `BACKLINKS_PERF` is set, so CI never
    pays the seed, while the measurement stays runnable/repeatable in-tree and reuses the crowi test
    harness (so it measures the real `findBacklinks`, with no hand-rolled model bootstrap to drift).
  - Done when a measured retrieval against the ~100k-page dataset meets the <~1s target, the
    `explain()` evidence shows the query is index-backed, and the no-rescan guarantee is confirmed
    (plus any surfaced index/query fix is applied)
  - _Requirements: 3.4_
  - _Depends: B1.12, B1.13_

  **Result — measured 2026-07-31. Target met with ~8x headroom; no index/query fix needed.**

  How to reproduce:
  ```
  MONGO_URI=mongodb://mongo:27017/growi?replicaSet=rs0 \
    BACKLINKS_PERF=1 pnpm vitest run page-link-read-perf
  ```
  (The harness rewrites the db name to `growi_test_<workerId>`, so the dev `growi` database is never
  touched. `BACKLINKS_PERF_PAGES` / `BACKLINKS_PERF_INBOUND` override the scale.) Safe against the
  shared devcontainer mongod — the warm runs only read and write their own database. The cold-cache
  run is **not**; it needs the separate procedure below.

  Environment: devcontainer MongoDB 8.2.9, wiredTiger, `rs0` single-node replica set, 16 cores /
  15.9 GB. Dataset: 100,001 pages, 205,000 link rows, hub page with 5,000 inbound sources. Pages
  carry the full real field set (`revision`, `creator`, `lastUpdateUser`, `parent`, `seenUsers`, …),
  giving a **427 B average document** against the 384 B seen in a real wiki — document size is what
  the FETCH-and-project read actually pays, so a stripped 185 B page would have understated it.

  Hub sources are mixed so the viewer filter really sifts: 60% public, 10% granted to a group the
  viewer belongs to, 10% granted to a group they don't, 10% owned by someone else, 5% owned by the
  viewer, 5% trashed ⇒ 3,750 of 5,000 visible. The viewer is a member of two real `UserGroup`s, so
  `generateGrantCondition` emits its `grantedGroups: {$elemMatch: …}` branch — without groups seeded
  that branch is omitted and the measured query would be structurally simpler than a real member's.
  The visible count is asserted, so this doubles as a correctness check at scale.

  | measurement | 5,000 inbound | 20,000 inbound |
  |---|---|---|
  | `findBacklinks` (full read path) | **median 128 ms** (min 122 / max 138) | **median 192 ms** (min 168 / max 216) |
  | └ `findBacklinkSources` (`distinct` on `{toPage}`) | median 7 ms | median 29 ms |
  | └ viewer-filtered `Page` query | median 115 ms | median 150 ms |

  One run's samples; repeated runs land at a 116–130 ms median for the 5,000-inbound case, with the
  max the noisy figure since the devcontainer shares its CPU. Read the medians as ~an order of
  magnitude under the target, not as a precise figure to regression-test against.

  **Cold cache** (`BACKLINKS_PERF_COLD=1` shrinks the server's WiredTiger cache below the working set,
  then restores it) — answers what happens when the pages are *not* already in memory:

  | cache vs working set | first read | settled median |
  |---|---|---|
  | 64 MiB vs 80 MiB (1.25x) | 163 ms | 128 ms |
  | 8 MiB vs 155 MiB (19x) | 141 ms | **164 ms** |

  Even with the cache 19x too small to hold the data, the read is 164 ms — still ~6x under target. So
  the warm figures are not an artifact of everything being cache-resident.

  **Never run the cold-cache test against the shared devcontainer mongod.** It shrinks the cache with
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

  - **Where the time goes:** the viewer filter, not the `distinct` — ~90% of the total. It is a
    `_id: {$in: [5k ids]}` fetch plus the grant `$or`, so it scales with the number of sources, which
    is the expected shape.
  - **Scaling:** 4x the inbound rows costs only ~1.5x latency (128 → 192 ms), i.e. sub-linear and
    still 5x under target. Extrapolating, the 1 s budget is not at risk until a hub reaches roughly
    100k inbound sources.
  - **Document size and group grants barely moved the number:** 2.3x bigger documents plus the extra
    `$elemMatch` branch cost ~1 ms (127 → 128 ms). Both were fixed because the earlier seed made the
    result *look* optimistic, not because the correction turned out to matter.
  - **Plans (all index-backed, no COLLSCAN anywhere):** `distinct` → `FETCH <- IXSCAN` on `toPage_1`;
    viewer filter → `PROJECTION_SIMPLE <- FETCH <- IXSCAN` on `_id_`; the save-path delete filter
    (`{fromPage, toPath: {$nin}}`) → `FETCH <- IXSCAN` on `fromPage_1_toPath_1`.
  - **No-rescan confirmed:** one `syncOutboundLinks` issues one `replaceOutboundLinks`, whose upsert
    and delete-prune filters are all scoped to the edited `fromPage`; a sibling page's rows are byte-identical
    afterwards and the collection total moves only by that page's delta.
  - **The `distinct` is not covered, and the fix for that was measured and rejected.** It runs
    `FETCH <- IXSCAN`, not `DISTINCT_SCAN`, because its key (`fromPage`) is not in the index it rides
    (`{toPage}`) — so Mongo opens each matching row to read one field. A `{toPage, fromPage}` compound
    makes the query covered. `measurements/b21-index-cost.mjs` measures what that costs and buys
    (205k rows, A/B/A' against drift):

    | | 2 indexes | + `{toPage, fromPage}` | |
    |---|---|---|---|
    | storage | — | **+3.2 MiB** (~16 B/row; ~150 MiB at 10M rows) | modest |
    | per-save write (10 links) | 6.05 ms | **6.04 ms** | no measurable cost |
    | `distinct`, 1 row per source→target | 7.3 ms | **10.1 ms** | **44% worse** |
    | `distinct`, 3 rows per source→target | 13.3 ms | **9.0 ms** | 39% better |

    **Not added — because it makes the common case slower, not because it costs too much.**
    `DISTINCT_SCAN`'s advantage is skipping duplicate keys; when each source links a target once,
    every `fromPage` under a `toPage` is already unique, so there is nothing to skip and the wider
    index is pure overhead. It only pays when a source links the same target several ways (path +
    permalink + anchor all resolving to one page — the case B1.15 asserts is de-duplicated).

    Revisit if real wikis turn out to average ≥2 rows per source→target pair; measure that first, with
    the script above. A `{toPage, fromPage}` index also cannot serve `toPath` alone, so it does not
    pre-empt the index B4 needs.

    > Corrects an earlier note here that justified skipping the index by "per-save write cost B2.2
    > just removed". That was asserted without measurement and is wrong: the write cost is
    > unmeasurable. The real reason is the negative read effect above.

- [x] B2.2 Coalesce and pace live extraction (write-path burst control)
  - Replace the B1.6/B1.12 inline per-event extraction with an in-process coalescing queue: the
    `create`/`update` handlers mark the page dirty (`Set<pageId>`); a paced drain re-reads each
    page's latest body at drain time and runs the existing upsert handler once per page.
    `handlePageUpsertById` stays the per-page unit — the queue is the seam. Pacing is a deployment
    knob, not a constant: the coalescing window is `backlinks:drainIntervalMs`
    (`BACKLINKS_DRAIN_INTERVAL_MS`, default 1000 ms) and the share of the event loop the queue may
    occupy is `backlinks:dutyCyclePercent` (`BACKLINKS_DUTY_CYCLE_PERCENT`, default 20), both read
    at service construction and passed into the queue. A drain runs until the queue is empty,
    resting after each page in proportion to the extraction time it measured — see design.md B2.2
    for why the original per-tick page budget (`BACKLINKS_MAX_PAGES_PER_DRAIN`, 3 pages) was
    replaced after review.
  - **B2.2 scope (delete):** the drain guards against a stale upsert by re-checking status at drain
    time and declining to index a page that is now `STATUS_DELETED` — keyed on deleted rather than
    published because a legacy page's `null` status means published. That closes the window
    coalescing opened (a soft delete keeps the `_id`, so the "page is gone" check does not catch it).
    Routing the delete to `reconcileDeletedPages` and clearing the rows the page already owned is
    done by the reconcile op and the delete-family handlers (**B5.2**/**B5.3**, subscribed in B5.7).
  - Best-effort/in-memory by design: a restart drops pending work (self-heals on next edit/backfill);
    the set is per-instance in multi-container deployments (safe because upserts are idempotent).
  - **Accepted limitation (review of B2.2):** a page whose upsert fails is retried on a later drain
    after `RETRY_BACKOFF_MS`, up to `MAX_UPSERT_ATTEMPTS` attempts; past that the queue gives up and
    logs the page at error level, and its rows stay stale until its next save or B3. The queue has a
    single drain timer, so a save arriving during a retry backoff waits for it too.
  - **Accepted limitation (review of B2.2):** an upsert that never settles leaves the drain flag set,
    and the instance then stops indexing until it restarts. Not guarded with a timeout, because a
    timeout cannot cancel the abandoned run — it would race it, and a resurrected stale run would
    overwrite a newer link set. Same repair path as any dropped work: the page's next save, or B3.
  - **Why (MongoDB impact):** every save runs `PageLink.replaceOutboundLinks`, two raw commands
    (an upsert of one row per extracted link, then a delete-prune of links no longer present) —
    each component write maintaining every `pagelinks` index. This story also cut the index set
    (measured when the model was Mongoose, from four to the two an actual query used — unique
    `{fromPage, toPath}` and `{toPage}`; the standalone `{fromPage}` is the compound's prefix and
    `{toPath}` had no query until B4, which later added `toPath_1` back); the three indexes now
    provisioned are listed under B2.1. Without coalescing, N rapid saves of one page = N full
    replaces of which N−1 are immediately obsolete, yet each still re-upserts every row,
    re-scans for the `deleteMany`, rewrites every index B-tree, and (under the `rs0` replica set)
    emits oplog entries that replicate to secondaries. A burst across distinct pages runs these
    replaces concurrently, contending for write tickets and collection locks with the
    latency-sensitive backlinks read (`findBacklinkSources`, a `distinct` on `{toPage}`) — so the
    write storm is what actually slows reader queries at the storage-engine level. Coalescing
    collapses same-page saves to **one** replace reflecting only the final link set (safe because
    `replaceOutboundLinks` is idempotent), cutting write volume, index maintenance, and oplog/
    replication traffic from N to 1; pacing then spreads distinct-page replaces in proportion to
    each page's extraction cost, converting an unbounded write spike into steady, bounded write QPS
    that coexists with reads. Delete must
    supersede a pending upsert because the upsert path uses `upsert: true` — running a stale upsert
    for a since-deleted page would re-create `pagelinks` rows for a non-existent source (orphan rows
    a reader could surface as phantom backlinks).
  - Done when: repeated saves of the same page within the coalescing window produce exactly one
    extraction / one `replaceOutboundLinks` call (asserted via a spy/count on the upsert
    handler); a burst of distinct-page saves is paced by measured extraction cost rather than run as
    one back-to-back spree (a page costing 10x as much to extract earns 10x the rest); a source that
    is `STATUS_DELETED` at drain time is not indexed, even when the event payload still reads as
    published (no row written for it); a page whose upsert fails is retried on a later drain rather
    than dropped, and abandoned with an error log after `MAX_UPSERT_ATTEMPTS`.
  - _Requirements: 3.5_
  - _Boundary: PageLinkService_
  - _Depends: B1.6, B1.12_

---

## Story B3 — Backfill of pre-existing pages

**Nature:** Online, throttled, resumable job, started by an
administrator from the admin settings with a chosen scope (all pages, the newest N, or the pages
edited after a date), picked up by a `CronService` poll and run as a self-paced loop (rest
proportional to work, per page), that populates rows for pages that existed before the feature.
Nothing starts on its own and there are no start environment variables. The control is the same on GROWI.cloud
as on-prem, bounded by the per-app limits only (design.md's Delivery decision).
Reuses the page-bulk-export scaffolding (`CronService` base, `createBatchStream`, cursor→resume
skeleton) and the B1 extractor; the new code is the in-memory `{path→_id}` map, the per-page upsert
sink (Prisma raw commands; `pagelinks` has no `Model.bulkWrite`), the paced loop, the atomic claim, the coverage record, and the admin endpoints and section.
Independent of B4/B5.

- [x] B3.1 Add the backfill job state model
  - Add a single-document model tracking backfill `status` (`idle` / `requested` / `running` /
    `complete` / `failed`; plus `stopped`), the admin's
    `requestedScope` and `requestedAt` and `stopRequested`, the run's `runCutoff`
    computed once at the first claim, `coverage` (`none` / `partial` / `all`) with `coveredSince`,
    a progress marker (the last `_id` processed, in `_id` order, reset at the start of each run),
    the `processed` count, `runTotal` (the pages in the run's range, counted once at the first claim), `completedAt`,
    `lastError`, and an atomic-claim field with `leaseExpiresAt` so only one instance runs the job and
    a claim held by a dead owner can be taken over once its lease expires
  - Create the document idle at boot with an upsert that uses `$setOnInsert` (idle, `coverage:
    none`), so a restart never resets coverage or progress and a missing document is recreated
  - Done when a unit test shows the claim succeeds once, is rejected for a second concurrent
    claimant while the lease is live, and succeeds for a new claimant after the lease expires, an
    `idle`, `stopped` or `complete` job is never claimed, a claim from `requested` clears a stale `stopRequested` while a take-over keeps a live one, an
    unconfirmed write or a non-positive `leaseMs` throws, a second boot leaves existing coverage and progress fields untouched, and a deleted document is
    recreated idle with coverage `none`
  - _Requirements: 4.3, 4.4, 4.7, 4.8_
  - _Boundary: PageLinkBackfillJob_
  - _Depends: B1.2_

- [x] B3.2 Implement the throttled, resumable backfill job
  - Implement a self-paced loop that walks the pages in `_id` order one at a time: build/reuse an
    in-memory path→id map (one projection query) for resolution instead of per-link lookups, extract
    links via the B1 extractor (passing the configured site URL), resolve permalink targets via an
    id-existence check against the known page ids (not the path map), upsert that page's rows, then
    rest. Persist the progress marker at each checkpoint and resume from it on restart
  - Add the two pure functions in `backfill/range.ts`: the run's `updatedAt` range from a scope and
    the current coverage (the gap only), and the coverage after a completed run
    (`coveredSince = min(coveredSince, runCutoff)`; `all` when the run had no lower bound)
  - Walk the run's range in one pass at the backfill duty (default 25%); the run is complete when
    the cursor is exhausted, and then records its coverage (`backfill/range.ts`). The duty is config-driven
    (design.md's Delivery decision)
  - Pace by resting `restRatio × pageCycleMs` after each page, where the page cycle is the body read,
    parse and writes (not the parse alone), with the charged work capped as in the live drain;
    extract the drain's rest computation into one pure function both call. Enforce a minimum
    interval between pages from `backlinks:backfillMaxPagesPerSecond`, so the per-app DB operation
    rate is bounded whatever the parse time. The rest
    is the yield, so there is no tick budget or slice limit. Checkpoint every N pages or T seconds:
    save the marker and counts, renew the lease. Guard against a second
    loop with an in-process `isRunning` flag reset in `finally`; skip immediately when no
    request is pending
  - Record `lastError` and set `status: failed` when the loop fails; the tick retries a failed job
    (retry policy settled below with the failing-page policy)
  - Resolve the requested scope to `runCutoff` once at the first claim (`since`: the date;
    `maxPages`: the `updatedAt` of the Nth newest page, read from the `updatedAt` index) and restrict
    the walk to the run's range (design.md); a scope already covered finishes at once. Check `stopRequested` at each checkpoint; when set, save the
    marker and counts, release the claim, set `stopped`, clear the flag and end the run. A claim from `requested`
    clears a stale `stopRequested`; a take-over keeps it. At the first claim also count the pages in the run's range once and store
    it as `runTotal`, and emit progress as processed / `runTotal`
  - Settle the remaining open questions and record them in design.md: write ordering against the
    live listener on the same page (can a stale backfill write overwrite fresher rows?), whether to
    cap the body size parsed (at what size, and how skipped pages are recorded) since one large page
    stalls the thread for its whole parse, the default for `backfillMaxPagesPerSecond`, whether to batch the body reads and the page-link
    writes (fewer commands, same documents; judge it from B3.4's DB-side numbers), which pages the walk scans (for example
    empty or trashed pages), defined once in `backfill/range.ts` and shared by the walk, `runTotal` and
    the admin counts, the checkpoint cadence and
    lease length (the lease must outlast the checkpoint interval plus the longest single rest), and
    the policy for a page whose write keeps failing. The pacing shape is decided: the per-page proportional rest
  - Done when running the job over a seeded dataset (including pages linked by permalink and by
    same-wiki absolute URL) populates rows equivalent to the live path, a re-run/resume adds no
    duplicates, no second loop starts while one is running, and progress is emitted on the admin
    channel; the page-rate floor is never exceeded on a seeded set of tiny pages, and for each scope (all, newest N, since a date) only the pages in the range are processed, and a
    second run over a wider scope processes only the gap and ends with the right coverage; and table
    tests cover the pure functions: all from none gives `all`; `since` from none gives `partial` at
    that date; a wider `since` after a partial run walks only the gap and lowers `coveredSince`; all
    after a partial run walks the gap and gives `all`; a scope already covered is a no-op
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 4.9_
  - _Boundary: PageLinkBackfillCron, backfill-range_
  - _Depends: B3.1, B1.3, B1.2_

- [x] B3.3 Register the backfill job and start it from a request
  - Start the backfill poll only while a run is outstanding: the job's `status` is `requested` or
    `running`, or `failed` with `retryAt` set (one predicate, read by the boot gate and the
    self-stop). At boot, after the boot upsert, schedule it only then; with `idle`, `stopped`,
    `complete`, or `failed` with no retry due, schedule nothing, and do not wait on a run. A tick
    claims a pending request, a `running` job whose lease has expired, or a `failed` job whose
    `retryAt` has passed, and runs the paced loop (B3.2); a tick that wins nothing stops the poll
    unless a run is outstanding, and a missing document stops it too. The tick reads the job
    document directly from the database, not through `configManager`; it runs every minute
  - Add the method the admin endpoints (B3.6) call after writing `requested`: start the poll in
    this process if it is not running and ask for one claim right away without waiting for the run.
    A claim asked for while a tick is in flight must not be dropped (design.md, "No overlapping
    loops")
  - Add `failedAttempts` and `retryAt` to the job model. The failure write increments the count and
    sets `retryAt` from the retry schedule (5 min, then 15 min, then 30 min, then none), and sets none when a
    Stop is pending; the first checkpoint after a claim resets the count, and the `complete` and
    `stopped` endings reset both; a claim clears `retryAt`; the claim filter matches `failed` only
    once `retryAt` has passed (design.md, "Failed run")
  - Note: edits the same server-setup file as B1.12 — sequence after it to avoid a merge
  - Done when booting with `status` `idle`, `complete`, `stopped`, or `failed` with no retry due
    schedules no poll; booting with `requested`, `running`, or `failed` with a retry due schedules
    it; after a run ends `complete`, the next tick stops the poll (tested with a schedule that stays
    armed, not with the scheduler stopped); a tick on a missing document stops it; the endpoint
    method claims a request at once and starts the poll when none is running, including when a
    tick is in flight; a failed run is not claimed before its `retryAt`, is claimed after it, and
    after the fourth failure in a row stays `failed` with no retry due and the poll stops; a retry
    that saves a checkpoint and then fails again is scheduled as the first retry (5 min), not the
    next one; a run that fails with a Stop pending gets no retry; each failure in a row waits its delay from the schedule; and a run claimed
    from a request still runs to completion and records its coverage
  - _Requirements: 4.1, 4.5_
  - _Boundary: crowi setup, PageLinkService, PageLinkBackfillCron, PageLinkBackfillJob_
  - _Depends: B3.2, B1.12_

- [x] B3.4 Backfill tests
  - Verify backfill output matches the live path; running twice or resuming after an interrupted run
    produces no duplicates; the atomic claim prevents two instances/ticks double-processing
  - Correctness cases: kill mid-run and resume (no missing or duplicate rows); two instances (only
    one works); owner stopped and lease expires (another takes over); artificially slow write
    (an idle tick does not start a second loop); backfilled rows equal the live path's for the same pages (4.2); a bounded run followed by an
    all-pages run ends with the same rows as one all-pages run, and the second walks only the gap (4.7);
    stop mid-run then resume ends with the same rows as an uninterrupted run, with no duplicates and
    coverage unchanged by the stop (4.9); a Stop clicked as the run finishes does not stop the next run
  - Done when these pass against a seeded dataset
  - Performance run (not part of CI): seed ~45–50k pages in a separate database (e.g. `growi_perf`)
    with `insertMany`, so the live listener creates no `PageLink` rows, using a realistic spread of
    body sizes and link densities. Measure total duration, throughput, tick duration distribution,
    event-loop delay (`perf_hooks.monitorEventLoopDelay`) and live-request p50/p99 with and without
    the job. Also measure the database side per app, which decides how many apps may run at once:
    operations per second, bytes written, oplog growth and replication delay, with many small
    pages as well as typical ones, at the default duty and with the page-rate floor. From the
    per-app duration across a realistic page-count spread, estimate how many apps may
    overlap (the cloud control has no other bound, design.md), and decide whether the fixed limits suffice or the app needs to back
    off when its own database round trips slow down (design.md's fallback). Agree the success numbers before running
  - Memory: the in-memory resolver (`backfill/link-resolver.ts`) holds every page's path and id for
    the whole run, so the app's memory grows with the page count. In the same performance run,
    measure the heap and RSS peak with and without the job, and extrapolate to the largest known
    customer size. Decide whether the growth is negligible against the app's memory limit; if it is
    not, revisit the in-memory resolution (design.md)
  - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.7, 4.9_
  - _Depends: B3.2_

  **Result — correctness cases: all covered** by `backfill/cron-recovery.exclusive.integ.ts` (new)
  and `backfill/cron.exclusive.integ.ts` (existing), sharing `backfill/cron.test-kit.ts`. Each new
  test compares the full `pagelinks` rows with an uninterrupted all-pages run over the same seed, and
  each was mutation-checked against a deliberately broken implementation.

  **Result — performance run, measured 2026-12-02.** The success numbers were agreed before the run.
  Memory and the event-loop p99 met them. The database rate sits at its bound. Duration, the single
  stall at the 256 KiB cap and the live-read p99 failed. That led to three decisions:
  - the cap was lowered to 160 KiB, which brings the longest stall to 0.76 s but also skips long
    text pages; the real share of those is unknown;
  - the duration figure was replaced with the measured one;
  - the live-read cost is accepted and documented.

  See design.md (PageLinkBackfillCron) for the decisions and research.md ("Decision: backfill pacing defaults and per-app limits after the performance run (B3.4)") for the reasoning.

  How to reproduce (`/256` pins the cap these runs were measured at, which the default no longer is):
  ```
  MONGO_URI=mongodb://mongo:27017/growi?replicaSet=rs0 BACKLINKS_BACKFILL_PERF=1 \
    BACKLINKS_BACKFILL_PERF_RUNS='tiny:10000@defaults/256#0,typical:5000@100/100000/256,typical:45000@defaults/256' \
    pnpm vitest run backfill-perf
  ```
  - **Harness:** `backfill/perf/backfill-perf.exclusive.integ.ts`.
    - It is opt-in, so CI never runs it.
    - It writes JSON to the gitignored `apps/app/tmp/backfill-perf/`.
    - Nothing else may use the mongod while it runs, because the command counts are server-wide.
  - **Run spec:** `dataset:pages@pacing[/capKiB][#reads]`. For example, `tiny:300@defaults/192#0` is a
    cap sweep point and `@25/20` sets duty/floor. Under `NODE_OPTIONS=--max-heap-size=<MB>` the JSON
    records `heapLimitMiB`.

  **How it measures:**
  - It drives the real `PageLinkBackfillCron` (`runPendingJob` → claim → paced loop) on the real
    clock, with production's `resolveBackfillPacing`.
  - Pages and revisions are seeded with `insertMany`.
  - Each dataset places 26 table-dense bodies: 20 just under the cap, and 6 at 1×, 2× and 4× over
    it.
  - The body mix is assumed, not tenant data. *typical* is 60% 1 KB, 25% 5 KB, 10% 30 KB, 4%
    table-heavy 20 KB and 1% 200 KB, averaging 7.9 KB. *tiny* is 120 B with one link.
  - Live traffic is an open-loop probe at 10 reads/s, free of coordinated omission. It alternates a
    guest page read (page plus body) with `findBacklinks` on a hub with 2,000 inbound links.
  - Environment: i7-12650H (16 threads), Node v24.15.0, MongoDB 8.2.9, single-node `rs0`,
    `micromark-extension-gfm-table` 2.1.2.

  | Criterion (agreed before the run) | Measured, 45k typical pages at the defaults of the time (256 KiB cap) | Verdict |
  |---|---|---|
  | Duration: 45k pages under 40 min | **65.3 min** (11.5 pages/s, achieved duty 23.4%) | ❌, figure replaced (below) |
  | Event loop: no single stall over 1 s at the cap, table bodies included | **1,020 ms** at 256 KiB; **755 ms** at 160 KiB in the sweep below, and 758 ms on the confirmation run at the new default | ❌ at 256, ✅ at 160 |
  | Event loop: p99 under 50 ms | 4.8 ms at 1 ms resolution / 43.3 ms at Node's default 10 ms | ✅ |
  | Database: about 60 cmd/s or less per app at 20 pages/s | 3.06 cmd/page, so **61 cmd/s at the floor**. The run itself averaged 34.6 and peaked at 47.4 (10 s windows); the tiny run peaked at 59.3 | ✅, at the bound |
  | Live reads: p99 at most 2× the no-job baseline | page read **153 ms** vs 8.5 ms; `findBacklinks` **186 ms** vs 50 ms; p50 did not rise | ❌, accepted (below) |
  | Memory: resolver growth at 45k pages under 50 MiB | **18.3 MiB** retained (heap + external, 426 B/page; load 146 ms) | ✅ |

  **Other runs:**
  - **tiny, 10k pages, defaults, no reads:** 10.0 min, 16.7 pages/s, 2.91 cmd/page.
  - **typical, 5k pages, full speed (100%, no floor):** 2.1 min at 40.3 pages/s. Page-read p99 was
    883 ms and the event-loop p99 197 ms at 10 ms resolution. This is the cost of a raised duty.

  **Writes for 45k pages:**
  - 404,801 rows, 43.3 MiB of data and 29.6 MiB of indexes.
  - Oplog for the job's collections: 104.4 MiB, about 2.4 KB/page.
  - Replication delay was **not measured**, because `rs0` is a single node; oplog growth stands in
    for it.
  - The longest checkpoint gap was 12.2 s, against the 60 s lease.

  **Cap sweep** (tiny, 300 pages, defaults, no reads):

  | Cap | Longest stall | Mean cycle of a near-cap page (giant table / many tables) |
  |---|---|---|
  | 256 KiB | 1,290 ms | 1,076 / 989 ms |
  | 224 KiB | 1,049 ms | 881 / 798 ms |
  | 192 KiB | 960 ms | 716 / 691 ms |
  | **160 KiB (new default)** | **755 ms** (758 ms on the confirmation run at the new default) | 606 / 567 ms |
  | 128 KiB | 709 ms | 524 / 472 ms |

  - The page cycle is linear in size, at 3.5–4.2 ms/KiB for table-dense bodies.
  - The longest stall is 1.2–1.4× the mean.
  - The maximum of 10 samples varies by about ±13% between runs: six runs at 256 KiB gave
    990–1,290 ms.
  - The near-cap pages are sized from the cap, but the mix's other pages are not. At 160 KiB the
    typical mix's 1% "huge" class (200 KB of text, about 0.22 s per page) is also over the cap and
    skipped, so the harness counts every page over the cap, not only the near-cap set.

  **Heap cap** (`--max-heap-size=614`, the heap production's entrypoint gives a 1 GiB container):

  | Run | Heap peak | RSS peak | Page cycle | Notes |
  |---|---|---|---|---|
  | typical 3k, full speed | 376 MiB (143 without the job) | 685 MiB (350) | 22.2 ms | |
  | typical 10k, defaults | 374 MiB (150) | 689 MiB (411) | 22.4 ms | 15.9 min |
  | Uncapped 45k run, for comparison | 1,103 MiB | 1,473 MiB | 20.3 ms | |

  The uncapped peak was uncollected garbage: under the cap the heap levels off, nothing runs out of
  memory, and per-profile page cycles stay within about 5% of the uncapped runs. A 512 MiB container
  was not measured.

  The 10k run's live-read p99 (445 / 527 ms) was higher than the 45k run's. The reason is that the
  20 near-cap pages take about 2.05% of a 10k run's time against 0.47% of a 45k run's, so the p99
  falls inside their stalls. That run was also heap-capped, which is a confound. During a backfill, a wiki's live-read p99 therefore depends on how many pages
  it has near the cap.

  **Caveats:**
  - Local mongod round trips are close to zero and the WiredTiger cache is warm, so cloud runs will
    be slower.
  - The live reads skip HTTP/Express, so a real page view has more chances to wait than the probe.
  - The baseline p99 rests on about 600 samples per kind, with no warm-up; its p50 sat slightly above
    the job window's.
  - The event-loop p99 is sample-weighted: one sample per stall against hundreds per idle second.
    The 10 ms-resolution values include the 10 ms interval itself (the idle p50 reads 10.1 ms).
  - The resolver loads every page document, empty and trashed ones included. The seed has neither,
    and its paths average 31 characters.
  - **Open input:** real page sizes, which were not available. Until real runs report their skipped
    counts, the share of pages the 160 KiB cap skips and the duration for a given wiki remain
    estimates.

- [x] B3.5 Re-extract the pages a recursive duplicate copies or a rename moves
  - Gap found in review of B2.2. A recursive duplicate bulk-inserts the copied descendants
    (`copyDescendantBatch` → `Page.insertMany` in
    `server/service/page/duplicate/copy-descendant-batch.ts`, shared by the v5 and v4 flows) and
    emits no per-page event, so neither half of
    `handlePageUpsert` runs for a copy: its own outbound links are never extracted, and existing rows
    whose `toPath` names a copy's path keep `toPage: null` (broken). The duplicated **root** is
    already covered: a root with a body goes through `PageService.create`, which emits `create` (an
    empty root is made by `createEmptyPage`, which emits nothing, but has no body to extract).
  - A rename has a related gap. Relative links resolve against the page's own path, so after a
    rename a moved page's stored `toPath`s still name the targets of its old location, and nothing
    re-extracts it: renames emit no `create`/`update`.
  - Duplicate: `copyDescendantBatch` emits `copyDescendants` with a `PageCopyDescendantsEvent`
    (`{ pageIds }`, `server/events/page.ts`): the ids of the copies the batch stored, never of a page
    it skipped. Emit it right after the insert, before the progress record and the tag copy, which
    can still fail: the recovery of an interrupted duplicate keeps the pages inserted so far, so a
    copy announced only after those steps would stay out of backlinks for good. `duplicate` does not
    help: it carries the *source* page and fires before the descendants are copied.
  - Rename: subscribe to the events a rename already emits. `rename`
    (`{ page, oldPath, newPath, user }`) carries the renamed page, on v5 and v4, recursive or not;
    `updateMany` (`pages, user, extras`) carries each batch of descendants the rename moved, still at
    their old paths. Enqueue the renamed page, and each non-empty page of a batch (an empty page has
    no body and never resolves by path). `renameDescendants` and `renameDescendantsV4` emit
    `updateMany` right after the path update, before the redirect insert: that insert can still
    fail, the caller logs and skips the error, and a resumed rename skips the pages already moved,
    so a batch announced only after it would never be re-extracted
  - Every listener only enqueues ids on the coalescing upsert queue, so each page runs the full
    `handlePageUpsert` (outbound and inbound) from its current path and body at drain time. Each
    catches and logs its own errors: `emit` is synchronous, so a throw would reach the operation
  - No body-size cap: every page is extracted, as on a normal save (design.md, research.md
    § subtree events)
  - Existing tests: `page-link-lifecycle.integ.ts`'s header and its B4.4 descendant-move spec say a
    descendant move causes "no index write" and is "invisible by construction"; after this the moved
    pages are re-extracted, so reword both (the source row stays unchanged, which is what the spec
    asserts). Every integration test that duplicates or renames a subtree now leaves a queue drain
    behind; run those suites too and watch for writes landing after cleanup
  - Option (b), accepting the gap, was rejected: the B3 backfill does **not** repair it (copies get
    `updatedAt = now`, and `runRangeFor` walks only pages older than the coverage boundary, nothing
    once coverage is `all`), so the copies would stay out of backlinks until each was edited
  - Done when integration tests driving the real `PageService` calls show that a recursive
    duplicate's copied descendants appear as backlink sources, that an existing link to a copied
    path resolves, and that a rename re-resolves a moved page's relative link against its new
    location; and a test of `copyDescendantBatch` shows that the event carries exactly the stored
    copies, including when the batch fails after the insert
  - _Requirements: 3.1, 3.2_
  - _Boundary: PageService (the duplicate module's `copyDescendants` event, the order of the
    rename's `updateMany` emit), PageLinkService_
  - _Depends: B1.12_

- [x] B3.6 Add the admin start, state, stop and resume endpoints
  - Add apiv3 admin routes behind `loginRequired` and `adminRequired`: GET the job state (status,
    processed and `runTotal` while a run is active, `coverage`, `coveredSince`, `completedAt`,
    `lastError`, and, computed on read for a partial coverage only, the number of pages not yet
    included (the `updatedAt`-index count with the walk's page filter)); POST start with a
    scope (`all`, `maxPages` N, or `since` date), which writes `requestedScope`, `requestedAt` and
    status `requested` and clears the previous run's `runCutoff`, `runTotal`, `progressMarker`,
    `processed` and `skippedPages` in the same write (the loop treats a claimed job with
    `runTotal == null` as a new run, design.md; without the reset a new start resumes the old
    range); POST stop, which cancels an unclaimed request (a new run's back to rest, a resumed
    run's back to `stopped`), sets `stopRequested` on a running
    run, and sets `stopped` directly when the run's lease has expired or when the job is `failed`
    with a retry due (clearing `failedAttempts` and `retryAt`); and POST resume, valid in `stopped`
    and `failed`, which sets `requested`, keeps the scope, `runCutoff` and the
    marker, resets `failedAttempts` and `retryAt` and clears `lastError`. A start also resets
    `failedAttempts` and `retryAt`, clears `lastError` and releases any claim. After start or resume writes `requested`, call the `PageLinkService` method from
    B3.3 that starts the poll in this process and claims at once; respond without waiting for the
    run. Validate the scope (N a positive integer, the date not in the future). Reject a start while
    a run is active (`requested`, `running` with a live lease, or `failed` with a retry due) and
    when coverage is `all`. Run the boot upsert before reading or writing, so a missing job document
    is recreated (design.md, "If the document goes missing"). GET returns `failedAttempts` and
    `retryAt`. Start, stop and resume record an admin audit activity (design.md, "Audit log")
  - Done when a non-admin is refused on every route; a valid start writes the request, clears the
    previous run's fields, and returns the state; a new start after a completed or stopped run walks
    its own range rather than resuming the old one; a start while a run is active, with coverage `all`, or with an invalid scope is rejected
    without changing the document; two concurrent starts leave exactly one request; after a partial run the not-included count equals
    the number of seeded pages older than `coveredSince` and excludes pages the walk skips; stop cancels an
    unclaimed request, flags a running one, and ends an expired-lease run and a `failed` job with a
    retry due directly; resume is accepted in `stopped` and `failed` and rejected otherwise; a start or resume is claimed in the same process without waiting for a
    tick; with the job document deleted, GET reports "not started" and a start succeeds; a
    successful start, stop or resume settles its audit action with the admin as the operator,
    emitted before the response, a refused or invalid one leaves an unsettled attempt, and GET
    records nothing
  - _Requirements: 4.5, 4.6, 4.8, 4.9, 4.10_
  - _Boundary: backlinks-backfill-admin routes_
  - _Depends: B3.1, B3.3_

- [x] B3.7 Add the admin settings section and the panel's partial-index state
  - Add an SWR hook for the job state and a section in the admin settings with a scope picker (all
    pages, newest N, edited after a date), progress (processed of `runTotal`, count and percent, capped at 99% until
    `complete` and with skipped pages as their own count, per design.md's "Counts shown to the admin") over the admin Socket.IO channel, the
    not-included count in the partial-coverage line, and the states
    in design.md's table: not started, running, failed with a retry due (when it retries; Stop or
    Resume), failed and not retried (Resume or a new scope), stopping, stopped (Resume or a new scope), partial coverage (the
    control stays), all pages covered (a status line, no control). Choose where it sits in the admin
    menu and add the i18n keys for every locale the repo keeps
  - Make the backlinks panel show an "index still building / partial" state whenever coverage is not
    `all` or a run is active, saying that pages not edited since `coveredSince` are not included
  - Done when component tests render each state with the right text and controls (no start control
    when coverage is `all`, a disabled one while running), a started run's progress updates without a
    reload, a run whose `processed` passes `runTotal` reads 99% (count capped at `runTotal`) until it is
    `complete` and 100% only then, and the panel shows the partial state for a partial index and none for `all`
  - _Requirements: 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10_
  - _Boundary: BacklinksBackfillAdmin, BacklinksPanel_
  - _Depends: B3.6, B1.11_

- [x] B3.8 Record skipped pages and run over them
  - Add `skippedPageEntries` (`{ pageId, revisionId, reason: 'over_cap' | 'failed', skippedAt }[]`),
    `skippedRunStartedAt` and `skippedRunOverCapUntil` to the job model and schema, and an empty
    array to the boot upsert. A job document without the array (written before it existed) reads
    as empty, including in the checkpoint's merge. Start, Stop and Resume leave the entries alone;
    Start clears the two skipped-run fields with the rest of the previous run
  - In `backfill/page.ts`, return why a page was skipped. In the run, collect the skipped and
    indexed page ids between checkpoints and merge them into the entries by `pageId` in the
    checkpoint's and the endings' fenced write (add or replace a skipped page's entry, remove an
    indexed page's), for every scope
  - Add `backfill/skipped-pages.ts` (pure): the done rule (page gone, not matching
    `BACKFILL_PAGE_CONDITION`, or a `revision` other than the entry's `revisionId`), the checkpoint
    merge, and the work set
    from the entries and the two fields
  - Add the `{ kind: 'skipped', ignoreSizeCap }` scope to the start request schema and the stored
    scope. At the first claim of such a run, drop the done entries, fix `skippedRunStartedAt`,
    `skippedRunOverCapUntil` (with `ignoreSizeCap`) and `runTotal`, and walk the work set's ids in
    `_id` order after the marker, with no cap for `over_cap` pages when `ignoreSizeCap` is set.
    Remove an entry found done during the walk without parsing. Leave `coverage`, `coveredSince`
    and `completedAt` unchanged at its endings
  - Done when: a run that skips pages leaves an entry per page with the right reason, and the
    entries survive a new Start, Stop and Resume; a run over skipped pages indexes every `failed`
    entry's page and removes the entry; without `ignoreSizeCap` the `over_cap` entries stay and
    their bodies are not parsed; with it, at most the 100 oldest `over_cap` pages are indexed, and
    with more than 100 a second run takes the rest; a page whose body is saved, or that is trashed
    or deleted, after its skip is dropped without parsing, and a page only renamed after its skip
    keeps its entry; a job document without the array is merged into without error; a page that fails again keeps its entry with a new `skippedAt` and is
    not retried again by a resume of the same run; a stopped, crashed or failed run over skipped
    pages resumes over the same work set and leaves the same entries as an uninterrupted one;
    coverage is unchanged by such a run; the pure functions are table-tested
  - _Requirements: 4.11, 4.13, 4.14, 4.15_
  - _Boundary: PageLinkBackfillJob model, backfill run / page / skipped-pages_
  - _Depends: B3.7_

- [ ] B3.9 Accept the run over skipped pages in the admin endpoints and the panel state
  - POST start accepts the `skipped` scope: refused while a run is active and when no entry is
    recorded (a new refusal, apart from `already_complete`), accepted at any coverage; a date scope
    is still refused at `all`. GET adds the number of pages not indexed and of `over_cap` ones,
    counted by the done rule while the entries are not empty; Start, Stop and Resume answer
    without them, as with the not-included count. The panel's `indexState` adds
    `hasSkippedPages`: whether any entry is not done by the same done rule, one existence query
    only while the entries are not empty, true if that query fails
  - Done when: a `skipped` start is accepted at `coverage: all` with entries recorded and refused
    with none or while a run is active; a date-scope start at `all` is still refused; GET's counts
    exclude done entries; `indexState.hasSkippedPages` is false with no entries and false once
    every entry is done (pages saved, trashed or deleted after their skip), with no run in between,
    and true while one is not done; the audit rows are recorded as for the other starts
  - _Requirements: 4.12, 4.13_
  - _Boundary: backlinks-backfill-admin routes, admin-commands, admin-state, panel-state,
    PageLinkBackfillJob model (`requestStart`: both refusals in its atomic filter, `coverage` not
    `all` only for the date kinds and the entries not empty for `skipped`)_
  - _Depends: B3.8_

- [ ] B3.10 Show the not-indexed pages and the run over them in the admin settings and the panel
  - Add the "N pages are not indexed" line to every rest state with entries not done, and at
    `coverage: all` replace the "all pages" line so it no longer claims every page. Add Start for
    skipped pages, and the opt-in "also index pages over the size limit (at most 100 per run)" only
    while an `over_cap` entry is not done, with its help text: the server may pause for a few
    seconds per large page, and may restart where its memory is small; best run at a quiet time. Make the panel's notice say some pages may
    not be included while `hasSkippedPages` is true. Update the `skipped` progress string, which says
    skipped pages are indexed on their next save, and add the new strings, in every locale
  - Keep the last not-indexed counts read across Start, Stop and Resume answers, as the
    not-included count is kept
  - Done when component tests render the not-indexed line and the control in each rest state, it
    stays after a Start, Stop or Resume answer, the
    opt-in only with `over_cap` entries, the start body for both opt-in values, no "all pages" claim
    at `all` with entries, and the panel notice with `hasSkippedPages`
  - _Requirements: 4.8, 4.12, 4.13, 4.14_
  - _Boundary: BacklinksBackfillAdmin, BacklinksPanel_
  - _Depends: B3.9_

- [x] B3.11 Parse each `over_cap` page of an opted-in run at most once
  - In the run over skipped pages with `ignoreSizeCap`, give an `over_cap` page its own treatment:
    one attempt, a checkpoint right before its parse that records its entry again (a new
    `skippedAt`, so it leaves the work set), and another right after it. A plain checkpoint before
    the recording write acts on a pending Stop
  - Done when: a run taken over after the process stopped during such a parse completes without
    parsing that page again and leaves its entry as `over_cap`; such a page whose one attempt fails
    is parsed once and recorded as `failed`; a Stop pending when such a page is reached stops the
    run before its parse, and the resume parses it; a run interrupted after such a page still
    leaves the same entries as an uninterrupted one
  - _Requirements: 4.14_
  - _Boundary: backfill walk / page / run-plan_
  - _Depends: B3.8_

---

## Story B4 — Link integrity across rename / move

**Nature:** Extends resolution so inbound links survive a target's rename/move. Inbound links need no
rename event: `_id`-stable `toPage` keeps links cached before the move valid, and
redirect-following keeps links resolvable when the source is re-saved after the move. This story adds
the redirect-following half of resolution plus the re-resolve-by-path repointing. A moved page's own
relative links are B3.5's. Independent of B3/B5.

- [x] B4.1 Add redirect-chain following to resolveToPageIds
  - Extend the resolver with the redirect step deferred from B1.4: follow the redirect chain to its
    endpoint and resolve there; handle multi-hop renames (A→B→C) via the redirect endpoint lookup;
    unresolved when neither a page nor a redirect resolves (the broken case). A permalink `toPath`
    still short-circuits by id (never needs redirect-following — 5.4)
  - **Match page view's precedence**: a redirect on the path outranks a live page at it, because
    `resolvePathAndCheckIdentical` follows the redirect without checking for a live page at the
    requested path. So the chain is looked up for **every** path in one lookup, not only for the
    ones that missed — a live hit does not settle the answer
  - Add the lookup as a new `PageRedirect.retrievePageRedirectEndpointsBatch` static and
    re-implement the existing singular `retrievePageRedirectEndpoints` over it, so the
    `$graphLookup` pipeline and deepest-hop rule exist once and page view cannot disagree with the
    link index about where a chain ends. Keep the depth cap a **parameter**: the save path passes
    `REDIRECT_CHAIN_MAX_DEPTH`, page view passes none (a cap there turns a much-renamed page's old URL into a not-found)
  - Done when tests cover single and double redirect chains resolving to the endpoint, a redirect
    winning over a live page at the same path, the unresolved case, several paths resolving in one
    lookup, converging chains keyed by input, a cycle advancing one hop rather than hanging, an
    uncapped walk running past the save path's cap, and a trashed target resolving through its trash
    redirect rather than reading as broken
  - _Requirements: 1.9, 5.1, 5.2, 5.3, 5.4_
  - _Boundary: resolveToPageIds, PageRedirect (batch static)_
  - _Depends: B1.4_

- [x] B4.2 Implement the re-resolve-by-path sync operation
  - Implement the row op deferred from B1.5: re-resolve inbound rows matching a given path (to repoint
    stale caches when a page appears at that path)
  - **Not only exact `toPath` matches.** B4.1 made resolution follow the redirect chain, so a row
    naming `/old` resolves here whenever `/old` redirects here — and it goes stale on the same event.
    Walk back from the path (`PageRedirect.retrieveFromPathsRedirectingTo`) to nominate candidates,
    then let `resolveToPageIds` decide where each one lands: a longer chain can carry a candidate past
    this path, so the reverse hop must never supply the target itself
  - Done when tests show inbound rows for a path get their `toPage` repointed when a page resolves
    at that path. The service's forwarding (which target it hands to the write) is unit-tested; the
    resulting row state is integration-tested against a real collection, since that is the
    observable contract
  - _Requirements: 5.1, 5.2_
  - _Boundary: page-link-sync, PageLink_
  - _Depends: B1.2, B4.1_

- [x] B4.3 Wire re-resolve into the create handler
  - Extend the B1.6 create handler to re-resolve inbound matches (`reResolveByToPath(page.path)`)
    after replacing outbound rows, so links that previously pointed at this path (from a prior
    occupant or a broken state) are corrected when the page is (re)created at it
  - Done when a unit test shows creating a page at a path repoints inbound rows that referenced that path
  - _Requirements: 5.1, 5.2_
  - _Boundary: PageLinkService_
  - _Depends: B4.2, B1.6_

- [x] B4.4 Integration tests (rename/move)
  - Cover: inbound links survive a target's rename/move (including descendant moves) with **no index
    writes** — resolution + `_id`-stable cache keep them valid; a permalink-based backlink keeps
    resolving after its target is renamed/moved with no index writes (5.4)
  - Done when these scenarios pass against the wired service through real rename/move operations
  - _Requirements: 1.9, 5.1, 5.2, 5.4_
  - _Depends: B4.3, B1.12_

- [x] B4.5 Bound how many chains one redirect lookup walks
  - Deliberately deferred out of B4.1 (judged out of that PR's scope), and independent of
    B4.2–B4.4 — pick it up at any point after B4.1.
  - B4.1 capped the *depth* of a chain (`REDIRECT_CHAIN_MAX_DEPTH` from the save path) but nothing caps the
    *width*: `retrievePageRedirectEndpointsBatch` receives every link path on the page, and B4.1's
    precedence decision means it receives them on **every** save rather than only the ones that
    missed. `$graphLookup` is memory-bound at 100MB and cannot spill to disk, so a page carrying
    thousands of links (generated content, imported trees) can fail the aggregation outright — the
    same failure mode the depth cap was added to prevent, reached through width instead.
  - **Why it matters more than the raw failure**: `PageLinkService.onUpsert` catches and logs the
    error without acting on it, so the page's `PageLink` rows silently stop being updated on that
    save and every save after it. There is no signal in the UI and no retry.
  - Fix: chunk `fromPaths` inside the static (one aggregation per chunk, results merged into the same
    map) so the caller cannot exceed the bound by passing a large set. Keep the chunk size a
    constant in the model, next to the reason — callers should not have to know it.
  - Consider covering `removePageRedirectsByToPath` in the same pass: it walks the graph the other
    way and is also unbounded, though it runs on delete rather than on save.
  - Done when a unit or integ test shows a `fromPaths` set larger than the chunk size resolves every
    input in more than one aggregation, with the same result as a single-chunk run
  - _Requirements: 5.1, 5.2_
  - _Boundary: PageRedirect (batch static)_
  - _Depends: B4.1_

---

## Story B5 — Broken / trashed link handling on deletion

**Nature:** Adds the delete-family reconcile, the derived target-state (`trashed`/`broken`), the
forward-link-health read, and the UI that surfaces it. Restore needs no write — derived state reads
the restored page's status. Independent of B3/B4.

> **B5.9 is numbered out of sequence on purpose.** It was added after B5.1–B5.8 were written, to fill
> the API/hook gap between the B5.4 server read and the B5.6 panel, and is listed below in its
> dependency position (after B5.4) rather than at the end. B5.5–B5.8 keep their numbers because
> already-completed B1 tasks cross-reference them by number; renumbering would break those
> references.

- [x] B5.1 Add the delete-side model primitive and target-state derivation
  - **The model is Prisma, not Mongoose** (B1.2's text is superseded — see its note). So this is not
    a mongoose static: it is a method in the `Prisma.defineExtension` block in
    `server/models/page-link.ts`, alongside `replaceOutboundLinks` / `findBacklinkSources` /
    `repointInboundLinks`
  - **Named `removeLinksForPages(pageIds)`, not `reconcileDeletedPages`.** Like its two siblings the
    primitive is named for its mechanism and writes unconditionally; the trashed-vs-gone *decision*
    is B5.2's service op, which keeps the name `reconcileDeletedPages`. Same split as
    `syncOutboundLinks` / `replaceOutboundLinks` and `reResolveByToPath` / `repointInboundLinks`
  - Two writes, one per direction: delete the gone pages' outbound rows (`fromPage $in ids`) first —
    they have lost their source and are what a reader could surface as a phantom backlink — then null
    every inbound cache pointing at them (`toPage $in ids` → `toPage: null`). **No new index** —
    both filters ride indexes that already exist via
    `migrations/20260901064500-add-indexes-to-pagelinks.js` (`fromPage_1_toPath_1` by prefix,
    `toPage_1`)
  - **The two halves cannot share an API.** The delete is `deleteMany` through the Prisma query API.
    The inbound null **must** be `$runCommandRaw` + `throwOnWriteErrors`: `pagelinks.updateMany`'s
    generated data input accepts only `toPath` (relation scalars are not settable through it, nor via
    the relation), **and** `utils/prisma.ts`'s client-wide `$allModels.updateMany` extension injects
    `v: { increment: 1 }`, which this prisma-only collection has no field for. Any query-API update on
    `pagelinks` is therefore a `PrismaClientValidationError` — verified against the database, since no
    `v`-less prisma-only model had ever been updated before. Not a transaction (derived cache,
    idempotent halves, standalone-MongoDB compatible — the trade `replaceOutboundLinks` documents)
  - State is derived, never stored (`toPage == null` → `broken`; target status `deleted` →
    `trashed`; else `normal`, including a `null`/`undefined` status, which is a v4-era published
    page). No standalone helper: B5.4, the only reader, derives it inside the target query it
    already issues
  - **Declare the `LinkTargetState` union here** (deferred from B1.1) in `interfaces/backlink.ts`, in the
    shape the design's § Data Models DTO section specifies
  - Done when an integration test shows the primitive removes the outbound rows and nulls the inbound caches for a batch of page
    ids while leaving unrelated rows alone
  - _Requirements: 6.1, 6.2, 6.3_
  - _Boundary: pagelinks Prisma extension (page-link.ts), interfaces/backlink.ts_
  - _Depends: B1.2_

- [x] B5.2 Implement the reconcile-deleted sync operation
  - Implement the reconcile op deferred from B1.5: reconcile a deleted page by checking its current DB
    state — still trashed → no-op (derived state shows trashed); truly gone → delegate to B5.1's
    `removeLinksForPages` (which removes the outbound rows and nulls inbound `toPage` → broken).
    This op keeps the name `reconcileDeletedPages` because it owns the decision; the model primitive
    it calls is named for the write
  - **Carried over from B2.2:** delete must supersede a pending coalesced upsert. B2.2 only stops the
    drain from writing *new* rows for a page that is now `STATUS_DELETED`; the rows the page already
    owned when it was trashed are still there, so this op is what actually settles them. The upsert
    path uses `upsert: true`, so a stale upsert for a since-gone page would re-create rows for a
    non-existent source — orphan rows a reader could surface as phantom backlinks.
  - **Raised in review of B5.1 — pass the batch through, do not accumulate it.** `removeLinksForPages`
    sends all of `pageIds` in one command, so an unbounded array would approach MongoDB's 16MB command
    cap and be rejected whole. This op must hand it the ids of the event payload it was called with and
    nothing more; it must not collect ids across events/batches into one call. Bounding each call is
    the caller's job: recursive delete and empty-trash payloads are already capped at
    `BULK_REINDEX_SIZE` (100), but group deletion's are not, so B5.3's handler chunks before calling
    this op. The primitives stay unchunked on purpose — see design.md § *Batching is the caller's
    job* and § *Delete-family payloads are not uniformly bounded*
  - Done when unit tests show reconcile no-ops a trashed page and nulls inbound `toPage` for a
    permanently-gone page, and the op issues one `removeLinksForPages` call per event payload
    rather than an accumulated id list. The pending-upsert criterion is an **integration**
    assertion instead (`page-link-service-handlers.integ.ts`) — against a mocked prisma a unit
    test can only show that the two calls happened, not that the rows ended up settled, and
    "rather than a re-created row" is a claim about the stored rows
  - _Requirements: 3.3, 3.5, 6.1, 6.2_
  - _Boundary: page-link-sync_
  - _Depends: B5.1_

- [x] B5.3 Implement the delete-family lifecycle handlers
  - Implement the service handlers deferred from B1.6: delete/deleteCompletely/syncDescendantsDelete
    all route to the state-based reconcile. Idempotent; tolerate already-removed pages
  - Also drop the page id from `PageLinkUpsertQueue`'s dirty set here, so a pending upsert is
    abandoned rather than merely declined at drain time (the queue side of B5.2's carried-over
    criterion)
  - **Raised in review of B5.2 — chunk the `syncDescendantsDelete` payload.** Group deletion
    (`PageService.handlePrivatePagesForGroupsToDelete`, action `delete`) hands
    `deleteMultipleCompletely` every private page of the deleted groups in one call, unbatched, so
    one `syncDescendantsDelete` payload can hold thousands of pages. Split the payload into chunks
    of `BULK_REINDEX_SIZE` and call `reconcileDeletedPages` once per chunk. See design.md
    § *Delete-family payloads are not uniformly bounded*
  - Done when unit tests invoke each handler with a fake event payload and assert the resulting row
    changes (removed/nulled), and a `syncDescendantsDelete` payload larger than `BULK_REINDEX_SIZE`
    reaches `reconcileDeletedPages` as several calls of at most `BULK_REINDEX_SIZE` ids each
  - **How the criterion is met.** The three handlers collapsed into one `handlePagesDelete`, which
    chunks the payload and reconciles one chunk at a time; a failed chunk is retried (up to
    `MAX_RETRY_ATTEMPTS` attempts in total, `RETRY_BACKOFF_MS` apart) and only then logged, and the
    rest still settle. Its own contract — no call above `BULK_REINDEX_SIZE`, every id exactly once,
    a failed chunk handed to `reconcileDeletedPages` again, the backoff honored, and a chunk that
    fails every attempt logged once without stopping the rest — is asserted in `page-link-service-handlers.spec.ts`. The
    row changes are asserted one layer down, against real rows, in
    `page-link-service-handlers.integ.ts` and `page-link.integ.ts`; the gone/trashed decision in
    `page-link-sync.spec.ts`; the queue side in `page-link-upsert-queue.spec.ts`
  - _Requirements: 3.3, 6.1, 6.2_
  - _Boundary: PageLinkService_
  - _Depends: B5.2, B1.6_

- [x] B5.4 Implement the forward-link-health read query
  - **Declare the `ILinkTarget` DTO here** (deferred from B1.1) in `interfaces/backlink.ts`, in the shape
    the design's § Data Models DTO section specifies — `targetState` required, **`pageId` nullable**
    (`string | null`). A `broken` row *is* `toPage == null`, so there is no page id to report; the
    original `pageId: string` was unsatisfiable for exactly the case this read exists to surface
  - Implement `findForwardLinkHealth` (a page's outbound rows whose derived target state is
    trashed/broken, mapped to `ILinkTarget`) in a new `server/services/find-forward-link-health.ts`,
    sibling to `find-backlinks.ts`; derive target state from `toPage`/target status rather than a
    stored flag
  - **Filter the targets through the shared viewer/grant filter.** `ILinkTarget` returns the
    target's `path`, and B4.1 made resolution follow the rename chain, so a `toPage` can point at a
    page that has since moved somewhere the viewer cannot read. Without this filter the endpoint
    leaks private paths to anyone who can read the linking page. `findBacklinks`' filter is on the
    *source* pages and does not cover this
  - **One query, not two round trips.** Deriving `trashed` needs the target's `status` and the leak
    fix needs the targets grant-filtered — the same documents — so issue a single
    `PageQueryBuilder(Page.find({ _id: { $in: targetIds }, status: deleted }))` +
    `addViewerCondition(user)` + `.select('_id path')`; every result is a trashed target. `broken`
    rows need no lookup at all
  - **Do not reuse `buildVisibleSourcesQuery`**: it calls `addConditionToExcludeTrashed()`, and
    trashed targets are precisely what this read reports. Build a separate query that applies the
    grant condition only, plus the trashed-status condition
  - Two shape rules the mapping must follow: `path` is the **target page's current path** for a
    trashed row but the row's **own `toPath`** for a broken one (no page exists; and `toPath` is text
    the linking author wrote, so it leaks nothing); and a **non-null `toPage` missing from the query
    result is omitted, never reported as broken** — "unreadable" and "gone" are indistinguishable
    there, and a truly permanently-deleted target becomes broken via B5.2's reconcile instead
  - A row whose own source is the target caches `null` (B4.2 clears it so a stale target cannot
    survive as a phantom backlink), so it reads as `broken` although the path resolves. Do **not**
    report it as a broken link — it is transient and `dropSelfLinks` removes the row on the source's
    next save
  - Done when an integration test shows forward health reports trashed/broken targets with the correct
    state, that a broken row carries `pageId: null` and its `toPath` as `path`, **and** that a target
    the viewer cannot read is omitted (distinct from a broken one), **and** that a self row is not
    reported as broken
  - _Requirements: 5.3, 6.1, 6.2, 6.3, 6.4, 2.1_
  - _Boundary: find-forward-link-health.ts, PageLinkService, interfaces/backlink.ts_
  - _Depends: B5.1, B1.7_

- [x] B5.9 Expose forward-link health over the API and the client hook
  - **Closes the gap between B5.4 (server read) and B5.6 (panel).** B5.4 produces `ILinkTarget[]` and
    B5.6 renders it, but nothing carried it across the wire: the B1 endpoint returns
    `{ backlinks }` only and `useSWRxBacklinks` resolves to `IBacklink[]`. Without this task B5.6 has
    no data source
  - **Extend the existing `GET /_api/v3/page/backlinks`, do not add a second route.** Same `pageId`,
    same viewer, same 404 semantics, and the panel renders both sections together — a separate route
    would cost a second round trip per panel open, a second hook, and a second registration in
    `apiv3/index.js`, with no independent cacheability. Add `linkTargets: ILinkTarget[] | null` to
    `IBacklinkResponse` (`null` when the forward-link lookup fails, `[]` when the page has no outgoing
    links) and have the handler call `findBacklinks` and `findForwardLinkHealth`
    concurrently (`Promise.all`) so the added field costs no extra latency
  - Widen `useSWRxBacklinks` to return `IBacklinkResponse` instead of `IBacklink[]` (keep the
    existing key and plain `useSWR` — grants change under a stable key, so it must stay revalidating).
    `BacklinksPanel.tsx` is the only production consumer (verified), so the breaking call-site change
    is absorbed by B5.6; the hook's own `backlinks.spec.tsx` and `BacklinksPanel.spec.tsx` mock the
    old return shape and are updated here
  - No new route registration and no new requirement: 6.4 already requires surfacing the indicator,
    and 1.1/2.1 already govern this endpoint
  - Done when an integration/route test shows the endpoint returns both `backlinks` and `linkTargets`
    for a readable page (with the same 400/404 behavior as before), a viewer who cannot read a target
    sees it omitted from `linkTargets` while `backlinks` is unaffected, and the hook test shows the
    response object is returned and revalidates on page-id change. On forward-link failure, return 200
    with `linkTargets: null` (backlinks still returned); a backlinks failure still returns 500
  - _Requirements: 1.1, 2.1, 6.4_
  - _Boundary: getBacklinksHandlerFactory (routes/backlinks.ts), useSWRxBacklinks, interfaces/backlink.ts_
  - _Depends: B5.4_

- [x] B5.5 Add the target-state badge to the list-item
  - Extend `BacklinkListItem` (from B1.10) with a trashed/broken target-state badge
  - A **broken** row has `pageId: null` (B5.4) — there is no page to navigate to, so render its `path`
    as plain text rather than a link. Only trashed and normal rows stay clickable
  - Done when the component shows the badge for trashed/broken targets, renders a broken row's path
    unlinked, and renders unchanged for normal ones
  - _Requirements: 6.4_
  - _Boundary: BacklinkListItem_
  - _Depends: B1.10_

- [x] B5.6 Add the forward-health section to the panel
  - Extend `BacklinksPanel` (from B1.11) with the secondary "outgoing links needing attention" section
    that flags trashed/broken outgoing links from the forward-health read
  - Reads `linkTargets` off the B5.9 hook payload. B5.9 widens the hook's return type from
    `IBacklink[]` to the whole response, so the incoming-list call site changes here too — deliberate
    churn placed in the task that is already rewriting this panel, not an unplanned break of B1.11
  - Done when the panel flags trashed/broken outgoing links; the incoming list and empty state are unchanged.
    When `linkTargets` is `null` (forward-link lookup failed), the panel renders "Couldn't check link status." (`data-testid="backlinks-link-status-unavailable"`, i18n key `backlinks.link_status_unavailable` in all five locales); `BacklinksPanel.spec.tsx` covers `null` versus an empty `[]`
  - _Requirements: 6.4_
  - _Boundary: BacklinksPanel_
  - _Depends: B5.9, B5.5, B1.11_

- [x] B5.7 Subscribe the delete-family lifecycle events
  - Extend the B1.12 subscription with delete/deleteCompletely/syncDescendantsDelete → the B5.3 handlers.
    The full subscribed set is create/update/revert (upsert) plus the three delete-family events
    (`revert` re-enqueues an upsert; its spec and integ coverage are noted under B1.12)
  - **Pin each event's payload shape here.** `EventEmitter.on` types its listener `(...args: any[])`,
    so the shape a listener declares is unverified: `syncDescendantsDelete` carries an **array**
    (both `server/service/page/index.ts:2297` and `:2391`) while `delete`/`deleteCompletely` carry a
    single document, and reading the array as one document settles nothing, silently. Covered in
    `page-link-service.spec.ts` — B5.8's real delete operations would catch it only incidentally
  - Done when deleting a page through the app reconciles `PageLink` rows accordingly
  - _Requirements: 3.3, 6.1, 6.2_
  - _Boundary: crowi setup, PageLinkService_
  - _Depends: B5.3, B1.12_

- [x] B5.8 Integration + E2E tests (delete/broken states)
  - Integration: deleted page is no longer an active source; trash → trashed; permanent delete →
    broken; restore → normal. E2E: an editor viewing a page that links to a trashed/deleted target
    sees the trashed/broken indicator for outgoing links
  - Done when these scenarios pass against the wired service through real trash/delete/restore
    operations and the E2E indicator flow passes
  - _Requirements: 3.3, 6.1, 6.2, 6.3, 6.4_
  - _Depends: B5.7, B5.6_

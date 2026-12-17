# Research & Design Decisions

## Summary

- **Feature**: `backlinks`
- **Discovery Scope**: Complex Integration (new server-side index woven into existing page
  lifecycle, permission, rendering, and migration subsystems)
- **Key Findings**:
  - GROWI has **no** links/backlinks infrastructure today; link handling is render-only.
    A new server-side link index (`PageLink`) is required, modelled as a Prisma-only collection (`pagelinks`, no Mongoose schema; indexes provisioned by a migration).
  - The existing remark/rehype link-resolution plugins (`relative-links`,
    `pukiwiki-like-linker`, `relative-links-by-pukiwiki-like-linker`) are **Node-compatible**
    and already resolve every link form (Markdown, wiki-link, raw HTML `<a>`) against a
    per-page base. Server-side extraction can reuse this exact pipeline, so the index sees
    the same links the renderer does — no second parser to drift.
  - The page lifecycle exposes a ready-made **event bus** (`crowi.events.page`, a Node
    `EventEmitter`). The search service already subscribes to it the way the backlinks index
    will. `PageService` needed only two small changes, for bulk writes (subtree-events decision).
  - Permission filtering is solved: the shared viewer filter (`PageQueryBuilder.addViewerCondition`)
    applies the same grant `$or` condition (`generateGrantCondition`) used everywhere else, including
    by `Page.findByIdsAndViewer`.

## Research Log

### Link extraction — can it run server-side, and what is reusable?

- **Context**: Requirements 1.2–1.4 demand recognizing Markdown, wiki-link, and raw-HTML
  anchors that target internal pages, while excluding external URLs, in-page anchors, and
  links inside code. We must extract these server-side at save time and during backfill.
- **Sources Consulted**:
  - `apps/app/src/services/renderer/rehype-plugins/relative-links.ts`
  - `apps/app/src/services/renderer/rehype-plugins/relative-links-by-pukiwiki-like-linker.ts`
  - `apps/app/src/services/renderer/remark-plugins/pukiwiki-like-linker.ts`
  - `apps/app/src/services/renderer/renderer.tsx` (`generateCommonOptions`)
  - `packages/core/src/utils/path-utils.ts` (`normalizePath`)
  - `packages/core/src/utils/page-path-utils/index.ts` (`isCreatablePage`)
  - `apps/app/src/components/ReactMarkdownComponents/NextLink.tsx`
- **Findings**:
  - `relativeLinks({ pagePath })` walks `selectAll('a[href]')` over the **HAST** (after
    `rehype-raw` has materialized raw HTML), resolving relative hrefs against `pagePath`.
    Zero DOM/`window` dependencies → runs in Node.
  - The pukiwiki rehype variant resolves wiki-links against a **trailing-slash base** (so
    relative wiki-links resolve as children, not siblings) — the per-type relative base.
  - Code spans/blocks never produce `<a>` nodes (they become `<code>`/`<pre>` text), so
    requirement 1.4 is satisfied structurally, not by a special case.
  - `isCreatablePage()` is the same gate `NextLink` uses to decide "internal page vs.
    external/non-page" — the correct target-scope filter.
- **Implications**: Extraction is a thin terminal step on the **existing** pipeline. We build
  a server processor from the same plugins, append a collector that harvests resolved `a[href]`
  values into an accumulator, then post-filter (strip `#`/`?` via `new URL(...).pathname`,
  `normalizePath`, `isCreatablePage`, drop self, dedupe). No new parser, no AST mutation.

### Page lifecycle events — how to stay in sync without touching PageService

- **Context**: Requirements 3.1–3.3 and 5–6 require the index to react to create/update/delete.
  The design subscribes to the event bus rather than editing `PageService`. The exceptions are the
  `copyDescendants` event added to the duplicate module, and the rename's `updateMany` emit, moved
  before the redirect insert (see the subtree-events decision).
- **Sources Consulted**:
  - `apps/app/src/server/events/page.ts` (PageEvent extends EventEmitter)
  - `apps/app/src/server/crowi/index.ts` (`this.events.page = new PageEvent(this)`)
  - `apps/app/src/server/service/search.ts` (existing subscriber precedent)
  - `apps/app/src/server/service/page/index.ts` (emit sites)
- **Findings — confirmed event payloads**:
  | Event | Payload |
  |---|---|
  | `create` | `(page, user)` |
  | `update` | `(page, user)` |
  | `delete` (soft / trash) | `(targetPage, deletedPage, user)` |
  | `deleteCompletely` | `(page, user)` |
  | `syncDescendantsDelete` | `(pages[], user)` — fires in **both** soft and complete descendant flows |
  | `rename` | `({ page, oldPath, newPath, user })` — the renamed page, on v5 and v4, recursive or not |
  | `updateMany` | `(pages[], user, extras)` — one batch of the descendants a rename moved, still at their old paths |
  | `copyDescendants` | `({ pageIds })` — one batch of the copies a recursive duplicate stored (added for backlinks) |
- **Implications**:
  - A new `PageLinkService` subscribes in `crowi` setup exactly like `search.ts`.
  - `syncDescendantsDelete` cannot tell soft from complete delete from its payload. This drove
    the **reconcile-by-current-DB-state** decision below.
  - Inbound links need no write on rename (see redirect decision). The renamed pages' own
    relative links do: they resolve against the page's path, so a rename re-extracts the renamed
    page through `rename` and its moved descendants through `updateMany` (see the subtree-events
    decision).

### Permission filtering — reuse the canonical grant condition

- **Context**: Requirement 2 forbids leaking pages a viewer cannot read.
- **Sources Consulted**: `apps/app/src/server/models/page.ts` (`addViewerCondition`,
  `addConditionToFilteringByViewer`, `findByIdsAndViewer`, `generateGrantCondition`).
- **Findings**: `findByIdsAndViewer(pageIds, user, userGroups?, includeEmpty?, includeAnyoneWithTheLink?)`
  takes a set of ids and returns only the readable ones, but it applies only the grant condition —
  trashed pages are not excluded — and hydrates whole documents.
- **Implications**: the read path builds the same query itself: `PageQueryBuilder` over the
  `fromPage` ids → `addViewerCondition` (the grant logic `findByIdsAndViewer` runs internally) →
  `addConditionToExcludeTrashed` → `_id path` only. Because the filter runs **per request**, grant
  changes are reflected with no index writes (requirement 2.4).

### UI/API conventions

- **Context**: Requirements 1.1, 1.7, 1.8 need a panel and an endpoint.
- **Findings**:
  - apiv3 routes are factory functions `(crowi) => [ ...middleware, handler ]`, registered in
    `routes/apiv3/index.js`; auth via `accessTokenParser([...scopes])` + `loginRequired`;
    user on `req.user`; responses via `res.apiv3(...)` / `res.apiv3Err(...)`.
  - SWR hooks wrap `apiv3Get`; the backlinks hook is plain `useSWR`, not `useSWRImmutable`, so a
    grant change is picked up when the panel is reopened (design.md, Client).
  - `PageAccessoriesModal` has a tab map (`PageAccessoriesModalContents`); a new tab plugs in.
  - `PageListItemS` / `PagePathLabel` already render a page's title+path for reuse.
- **Implications**: No new framework patterns; the feature follows established route/hook/panel
  conventions.

## Architecture Pattern Evaluation

| Option | Description | Strengths | Risks / Limitations | Notes |
|--------|-------------|-----------|---------------------|-------|
| Server-side index via event listener (**chosen**) | Extract links at save, persist `PageLink` edges, react via `crowi.events.page` | Single trust boundary; backfillable; covers every write path; almost no `PageService` edits | Index lags HTTP response by the async listener window (same as search) | Mirrors `search.ts` precedent |
| Client-side reporting | Browser reports rendered links | Reuses client render | Only runs on view; no backfill; server must re-validate anyway | Rejected |
| Synchronous in-line write inside `PageService` | Write index inside the save transaction | Always current | Couples to `PageService`; raises save latency | Rejected |
| Derived target-state (no broken/trashed flags stored) (**chosen**) | Store only `toPage` id cache; derive normal/trashed/broken at read from target page status | `_id`-stable cache survives rename & restore with **no** write-time work | Read path must join target status | Resolves the trashed-vs-broken question |

## Design Decisions

### Decision: `toPage` is an `_id` cache; link target state is **derived**, not stored

- **Context**: Requirements 6.1–6.3 require distinguishing *trashed (recoverable)* from
  *broken (permanently gone)* targets and returning to *normal* on restore.
- **Alternatives Considered**:
  1. Null `toPage` on soft-delete and delete the page's `fromPage` rows — collapses "trashed" into "broken", and
     makes restore require re-resolution + a restore event.
  2. Store an explicit `state` enum column, mutated on every lifecycle event — more writes,
     more event coupling, more drift surface.
  3. **Keep `toPage` pointing at the stable page `_id`; derive state at read time from the
     target page's existence/status.**
- **Selected Approach**: (3). `toPage` is only ever `null` when no page and no redirect chain
  resolves `toPath`. A soft-deleted (trashed) page keeps its `_id`, so inbound `toPage` stays
  valid and the read path reports `trashed` from the target's status; restore needs no write.
  Only **permanent** delete nulls inbound `toPage` → `broken`. A link to the old path that is
  (re)extracted after the trash also reads `trashed`, not `broken`: a soft delete leaves a
  `PageRedirect` from the old path to the `/trash/...` path, so resolution follows it to the
  trashed page.
- **Rationale**: GROWI keeps `_id` across rename and trash; deriving state from the live target
  is the minimal model that satisfies requirements 5 and 6 with the fewest write-time hooks.
- **Trade-offs**: Read path must fetch target pages' status (one extra indexed lookup); in
  exchange, rename/move/restore need **zero** index writes.
- **Consequence**: the shared viewer filter does not exclude trashed pages, so the backlink-source
  query adds an explicit non-trashed condition.

### Decision: delete-family handlers **reconcile by current DB state**, not by event semantics

- **Context**: `syncDescendantsDelete` fires for descendants in *both* the soft-delete and the
  permanent-delete flows, with an indistinguishable `(pages[], user)` payload.
- **Selected Approach**: All of `delete`, `deleteCompletely`, `syncDescendantsDelete` route to
  one idempotent `reconcileDeletedPages(pageIds)` that checks each page's **current** state:
  - page still exists (trashed) → no-op (derived state covers it);
  - page truly gone → remove its outbound rows and null inbound `toPage` (→ broken).
- **Rationale**: Robust regardless of which flow emitted the event; idempotent and safe to
  re-run. Listeners run after the operation, so the DB reflects the final state.
- **Trade-offs**: One existence check per affected page; avoids brittle event-type branching.

### Decision: coalesce live extraction through an in-process dirty-set drained under a duty cycle

- **Context**: Requirement 3.5. Extraction is CPU-bound (~120–140 ms per 60 KB body) and runs on
  the single JS thread. Without control, a burst of saves runs full-body parses back-to-back and
  blocks the event loop, degrading live request latency.
- **Trace evidence** (how saves actually reach the `update` event):
  - The `update`/`create` events fire only from an **explicit save** (`PageService.updatePage`
    `apiv3Put('/page')`), triggered by the Save button or Ctrl-S. There is **no client autosave**
    interval; the editor's only debounce (100 ms) drives the *preview*, not saving.
  - Under Yjs, co-editors share a **single** server-side document; continuous edits persist to the
    `yjs_writings` collection (not a Page revision) and do **not** emit `update`. So N users editing
    one large doc produce **one** `update` event per explicit save, not N concurrent extractions.
- **Why coalescing matters to MongoDB as well**: every save runs `replaceOutboundLinks`, an upsert
  of one row per link plus a delete-prune, each maintaining every `pagelinks` index and writing
  oplog. N rapid saves of one page would be N replaces of which N−1 are immediately obsolete, and
  concurrent replaces contend for write tickets with the latency-sensitive backlinks read (the
  `distinct` on `{toPage}`); coalescing cuts that to one replace reflecting the final link set.
- **Selected Approach**: `create`/`update` handlers enqueue `pageId` into an in-memory `Set` instead
  of extracting inline; after the coalescing window (`drainIntervalMs`) a drain re-reads each queued
  page's latest body and runs the upsert handler, until the queue is empty. After each page it rests
  `charged × (100 − duty) / duty`, where `charged` is the measured extraction time.
  - Same-page saves coalesce for free (the `Set` dedupes); the duty-cycle rest paces parses for the
    many-distinct-pages case, yielding the loop between them.
  - A `delete`-family event removes the id from the set and routes to `reconcileDeletedPages`, so a
    stale upsert cannot re-create rows for a deleted page.
- **Rationale**: The upsert is idempotent last-writer-wins, so intermediate saves carry no
  information and collapsing them loses nothing. Pacing (not parallelism) is the right lever for
  CPU-bound work on one thread.
- **Alternative rejected — a bounded number of ids per tick.** Extraction cost spans ~700x across
  bodies (1.6 ms at 0.2 KiB, 8.4 ms at 3.2 KiB, 88 ms at 32.6 KiB, 1116 ms at 333 KiB), so a
  page-denominated budget is at once a ~2.5% duty cycle for typical pages and a licence for ~3.3 s
  of blocking for three large ones. design.md, § Live drain: coalescing and pacing, states the
  resulting rules.
- **Trade-offs**: The index trails the save by the coalescing window plus the paced drain of the
  pages queued ahead — consistent with the already-async listener. The set is best-effort and
  in-memory: a restart drops pending work, and that page stays stale until its next save (a
  just-saved page usually sits inside the covered range, so the backfill reaches it only while
  coverage is `none`). Coalescing is per-instance in multi-container deployments (safe because idempotent, but
  less dedup). A durable queue / off-thread parsing stays deferred.

### Decision: resolve `toPage` through `PageRedirect`; inbound links need no write-time work on rename

- **Context**: Requirement 5 (links survive rename/move, including descendants).
- **Selected Approach**: Resolution order — `PageRedirect.retrievePageRedirectEndpointsBatch(allPaths, REDIRECT_CHAIN_MAX_DEPTH)`
  for every path, concurrently with the live path lookup; a path with a redirect resolves at its
  chain's `end.toPath`, a path without one resolves at its own live page; else unresolved. Because
  rename keeps `_id`, existing inbound `toPage` caches stay valid; new links to the old path resolve
  via the redirect chain.
- **Rationale**: Matches what a user clicking the stale link actually experiences; keeps
  `toPath` faithful to the body. `$graphLookup` handles double renames (A→B→C) in one query.
- **Redirect before live page, for every path**: page view's `resolvePathAndCheckIdentical`
  follows a redirect without ever checking for a live page at the requested path, so resolving the
  live page first would answer differently from a click whenever a path both holds a page and kept
  a redirect. On a not-yet-migrated install that state is the *normal* outcome, not a failure case:
  the v4 path (`createV4`, taken whenever `app:isV5Compatible` is false) never touches
  `PageRedirect`. The v5 `create` deletes the path's redirect before writing the page (and refuses
  to create when that fails), but data written before it did so can still hold both. Precedence
  cannot be treated as a defense against a rare failure.

  **Cost of the agreement, accepted deliberately**: the redirect aggregation cannot be limited to the
  paths that missed — a live hit does not settle the answer — so it runs on every save (three
  concurrent queries instead of two, plus the endpoint query only for endpoints the path query did
  not already answer). Agreeing with a click is worth more than the query. Do **not** restore
  live-page-first as an optimization: it reintroduces the disagreement, and the v4 path keeps it
  necessary.
- **Batched on the model, not per link**: a page commonly carries several paths that resolve to
  nothing — renamed targets, but also the ordinary habit of linking to not-yet-created pages — and
  every save re-resolves all of them. Matching with `$in` keeps that at one aggregation regardless
  of how many paths a page carries. The batch lives as a `PageRedirect` static
  (`retrievePageRedirectEndpointsBatch`) and the singular `retrievePageRedirectEndpoints` — which
  page view uses for its "redirected from" banner — is a lookup over it. Rejected alternative: a
  backlinks-local batch resolver, which duplicates the `$match` + `$graphLookup` + deepest-hop
  logic; two copies can drift (a `maxDepth` cap, a collection rename) so that page view and the
  link index disagree about where a chain ends, which is exactly the invariant this feature relies
  on.
- **Trade-offs**: Redirect records accumulate: nothing prunes them automatically, and
  `removePageRedirectsByToPath` runs only from the page unlink route — a data-hygiene caveat, not a
  correctness one. The save path caps its walk at `REDIRECT_CHAIN_MAX_DEPTH`, since `$graphLookup`
  is memory-bound at 100MB and cannot spill to disk, so an unbounded walk fails the whole
  aggregation rather than degrading. **The cap is an argument, not a property of the static**: a cap
  inside the shared pipeline would make page view answer a URL whose chain is longer than the cap
  with a not-found (an intermediate hop holds no live page). Page view therefore calls the static
  with no cap, and only the save path passes one. (`removePageRedirectsByToPath` walks the graph
  the other way and is also uncapped; it runs on unlink, not on save.) **Breadth is chunked**:
  `fromPaths` are split into batches of `FROM_PATHS_CHUNK_SIZE` (100), so no single aggregation
  sends a `$in` of unbounded size into a stage that cannot spill to disk.

### Decision: re-extract the pages a subtree operation wrote, from events that carry their ids

- **Context**: A recursive duplicate copies its descendants with one `insertMany` per batch and
  fires no per-page event, so the copies get no outbound rows and existing links to their paths
  stay broken. The duplicated **root** is already covered: a root with a body goes through
  `PageService.create`, which emits `create`; an empty root is made by `createEmptyPage`, which
  emits nothing but has no body to extract. A rename moves pages without a `create`/`update` either,
  and relative links resolve against the page's own path, so a moved page's stored `toPath`s keep
  the old location.
- **Alternatives**:
  1. Listen to events that carry the ids of exactly the pages the operation wrote (**chosen**):
     `rename` and `updateMany` for a rename, both already emitted on v5 and v4, and a new
     `copyDescendants` that `copyDescendantBatch` emits for each batch of copies.
  2. Subscribe to `syncDescendantsUpdate` and re-list the subtree by path. Rejected: its payload is
     only the subtree's top page (the v4 duplicate sends a bare `{ path }`), so every event costs a
     subtree query; it also fires on recursive delete, revert and "overwrite scopes of all
     descendants", which need no re-extraction; and a non-recursive v4 rename does not emit it, so
     that page's relative links would stay stale. Its only advantage is that it needs no
     `PageService` change.
  3. Accept the gap. Rejected: the backfill cannot repair it. Copies get `updatedAt = now`, and a
     run walks only pages older than the coverage boundary (nothing once coverage is `all`), so
     the copies would stay out of backlinks until each was edited, with nothing to show why.
  4. Subscribe to `duplicate`. It does not help: it carries the *source* page and fires before the
     descendants are copied.
- **Selected Approach**: each listener enqueues the ids its event carries on the live upsert queue,
  skipping the empty pages of an `updateMany` batch. The drain re-reads each page, so the old paths
  in `updateMany` do not matter.
- **Why the batch events come right after the write that stores the pages**:
  - *Duplicate*: before the progress record and the tag copy. The recovery of an interrupted
    duplicate neither continues nor deletes the copy, so a stored copy announced only after a step
    that failed would never be indexed.
  - *Rename*: before the redirect insert. That insert can fail, the caller logs the error and moves
    on to the next batch, and a resumed rename skips the pages already moved, so a batch announced
    after it would never be re-extracted. growi-vault reads the same event and does not depend on
    the redirects.
  - Remaining gap: a failure of the path update itself still throws before the emit, so the pages an
    ordered `bulkWrite` moved before the failing one are not announced.
- **No body-size cap, unlike the backfill (160 KiB)**: the live queue rests after every page in
  proportion to its extraction time (`restMsFor`; 4× the work at the default 20% duty), so stalls
  never run back to back. The worst stall during a subtree drain is one extraction of its largest
  page — the same stall a normal save of that page already causes, since the live path has no cap.
  A cap would add no protection and would leave the skipped pages stale with no visible sign.
- **Trade-offs**: a rename or duplicate near the root queues its whole subtree; the drain takes as
  long as the pacing allows, and saves of other pages wait behind it in the same queue. Neither
  drain time nor commands per page has been measured for the live path (the performance harness
  measures only the backfill). The queue is in memory, so a restart mid-drain loses the remaining
  ids, with no record of which pages were missed. The in-memory queue (design.md, Non-Goals) assumed
  one page per save; if a subtree's loss matters, the direction is one durable record per operation,
  kept outside the PageOperation (which refuses overlapping operations while it exists), holding the
  path range to re-process and how far processing has got. Extraction always rebuilds from the
  page's current path and body, so a later rename of the same pages can drop the earlier record's
  remaining work.

### Decision: requirement 6.4 implies a **forward-link health** read over the same index

- **Context**: 6.4 — when an editor views a page that links to a trashed/deleted target,
  indicate it. This is the *outgoing* direction.
- **Selected Approach**: The `PageLink` table is a directed link graph. Backlinks read reverse
  edges (`toPage = X`); forward-link health reads forward edges (`fromPage = X`) and surfaces
  rows whose derived target state is `trashed`/`broken`. Both reuse the same model, resolution,
  and derived-state logic; the forward view is presented within the Backlinks panel.
- **Rationale**: One index serves both directions; no extra storage. Delivery order of the
  forward-health surface is a backlog concern (requirements doc defers ordering).

### Decision: build vs. adopt — reuse the renderer pipeline, build only the collector

- **Generalization**: Backlinks (reverse) and forward-link health (forward) are the same
  directed-edge query in two directions — modeled once as `PageLink`.
- **Build vs. Adopt**: Adopt the existing remark/rehype link plugins, `normalizePath`,
  `isCreatablePage`, the shared viewer filter (`addViewerCondition`), `PageRedirect`, the event bus, migrate-mongo (indexes
  only), and `CronService` + the page-bulk-export job pattern (backfill). Build only: the
  `PageLink` model, a pure `extractInternalLinkPaths` collector, the resolution helper, the listener
  service, the backfill cron + its job/claim model, one apiv3 route, one SWR hook, and the panel
  components.
- **Simplification**: No queue/worker in v1 (event listener is the seam); no stored state enum;
  no rename hook for target state (it needs no write); `rename`, `updateMany` and `copyDescendants`
  re-extract the pages a rename or duplicate wrote in bulk; `revert` (restore) is subscribed only to re-extract the restored page's own outbound links; no second Markdown parser.

### Decision: backfill is an online `CronService` job, not a boot-time migrate-mongo migration

- **Context**: Requirement 4 (backfill pre-existing pages). The obvious shape, a migrate-mongo data
  migration, has two problems for wikis with very many pages.
- **Finding 1 — migrate-mongo blocks boot.** GROWI runs migrations synchronously in the Docker
  entrypoint (`runMigration` in `docker-entrypoint.ts`, `execFileSync`) *before* `spawnApp`, and via
  the `preserver` npm hook. A data migration ⇒ the wiki is **offline for the full backfill
  duration**.
- **Finding 2 — per-link resolution is the real cost.** Resolving one link at a time is
  `findByPath` (+ redirect `$graphLookup`) × millions of links ⇒ potentially hours. (This drove
  both the backfill's in-memory map and batching the live resolver — see the redirect decision
  above.)
- **Finding 3 — process model.** GROWI is a **single Node process**, no `worker_threads`, no job
  queue, no distributed lock; horizontal scaling = multiple containers on one MongoDB. The
  closest precedent for a heavy background job is the **page-bulk-export job** (extends
  `CronService`, streams pages, persists a progress marker, has a companion in-progress check),
  and the Elasticsearch reindex (streams, GC per batch, admin Socket.IO progress).
- **Selected Approach**:
  1. migrate-mongo creates **only the indexes** (fast, safe to block on at boot).
  2. The heavy backfill is an **online job** started by a `CronService` poll and run as a
     self-paced loop: after each page it rests in proportion to the work (the duty cycle over
     measured time is the throttle), resumable via a progress-marker document (last `_id`, saved at
     checkpoints after the pages' writes), run-once + multi-instance-safe via an **atomic Mongo
     claim** (`findOneAndUpdate`) with a lease renewed at checkpoints for crash recovery, an
     in-process overlap flag, progress over the admin Socket.IO channel.
  3. Resolution during backfill uses an **in-memory `{path → _id}` map** built from one projection
     query (hash lookups, not per-link DB round-trips). Redirect-following is skipped: a backfilled
     link to a renamed path reads broken until the linking page, or the target, is saved again.
  4. It reuses the page-bulk-export job's `CronService` base and marker→resume skeleton, but reads
     pages in keyset batches (`_id > marker`, 100 at a time) rather than through `createBatchStream`
     over one long-lived cursor, because the rests between pages could outlast the server's idle
     cursor timeout. The new code is extraction/resolution, the in-memory map, the write sink
     (`syncOutboundLinks`, one `replaceOutboundLinks` per page), and an atomic claim (stronger than
     the bulk-export watchdog race).
- **Parse cost is linear in body size** (measured through the real `extractInternalLinkPaths` on
  synthetic bodies, median of 3 after warm-up, one machine; the benchmark script is not kept). Per
  KiB: text ≈1.5 ms, table-dense bodies ≈2.5 ms (many 10×4, 50×6 or 300-row tables, or one giant
  table), log/code blocks ≈0.4 ms, a draw.io block ≈0.2 ms (stored inline as a ```` ```drawio ````
  fence and parsed as a single `code` node; attachments add only a short reference), a mixed page
  ≈0.9 ms. Reaching ~100 / 250 / 500 / 1000 ms takes about 70 / 190 / 350 / 700 KiB of text (≈13k /
  35k / 64k / 129k words) and about 45 / 105 / 210 / 400 KiB of tables (≈600 / 1,500 / 2,800 /
  5,000 rows; the 1 s point is extrapolated from 864 ms at 336 KiB). Reference pages: a typical
  600-word page 5 ms, a 7,000-word document 48 ms, a 1,000-row table 217 ms, a runbook with a table
  and code 33 ms, a 60 KB text body about 87 ms. Through the whole page cycle (reads and writes
  included) table-dense bodies near the cap cost more: see the performance-run decision below.
- **Parser pin — `micromark-extension-gfm-table` ≥ 2.1.2**: up to 2.1.1 the GFM parse is quadratic
  in table cells (400 ten-row tables, 202 KiB: 10.7 s against 232 ms with plain remark-parse; one
  1,000-row table 1.6 s; 800 ten-row tables 44 s). `EditMap.add` scanned the whole edit list on
  every edit (about 90% of parse time in a CPU profile); 2.1.2 indexes edits by position and
  parses 405 KiB / 8,000 rows in 1.2 s. A workspace override pins it because remark-gfm reaches the
  package through `micromark-extension-gfm`, which only asks for ^2.0.0. Not chosen: an extraction
  pipeline without the table construct (plain remark-parse plus the autolink-literal extension) —
  about 2.5× faster than 2.1.2 on table-dense bodies (0.55 s against 1.4 s at 422 KiB) and the same
  links on a 1,200-link fixture, but it differs from the renderer where GFM splits cells
  (`[a | b](/x)`, `|` in a link destination) and gives up a single source of link forms.
- **Scale assumption (customer data)**: the largest known wiki has 45k pages, most are under 3k,
  and a few sit at 8k–20k. Self-hosted installs may be larger, which is why the job stays online and
  throttled rather than assuming small wikis. The measured duration is in the performance-run
  decision below.
- **Scheduler facts that shape the throttle** (node-cron 3.0.3 source): the callback is not
  awaited and there is no no-overlap option, so ticks can overlap on a slow write; a tick due
  while the previous is running is dropped (`recoverMissedExecutions: false`) and the next starts
  immediately; polling is once per second. Hence the overlap flag, and a measured-time throttle
  instead of `cadence × chunk size`.
- **Duty cycle vs. stall length**: the duty cycle is the average share of wall time the job is
  active; only its synchronous parsing blocks the event loop. What live requests feel is the longest
  uninterrupted block, which the per-page rest bounds at one page. Success is judged on event-loop
  delay max/p99 (`perf_hooks.monitorEventLoopDelay`), not on the duty number.
- **Considered and deferred — MongoDB `$regex` prefilter**: skip parsing pages whose current
  revision cannot contain a link. Deferred because (1) the benefit is unmeasured (27% pass rate on
  59 short dev pages says little); (2) the regex is a second definition of "a link", and a miss
  means permanently missing backlinks, silently — a dev regex missed reference-style links,
  `<https://…>` autolinks and possibly bare URLs (unverified against the extractor); (3) it must
  target only each page's *current* revision (a naive all-revisions query matched 2× as many);
  (4) DB read load is similar to the plain scan, which reads every body anyway. If added: one
  source of link forms or a drift test against the extractor, and a deliberately broad regex.
- **Other options ruled out**: *lazy per target* — not exact (relative links, wiki-links,
  renames) and depends on Elasticsearch; *lazy on view of the source page* — cannot work, rows live
  under the source page; *lazy start (first backlinks panel open)* — cheap and could be added later
  without changing the job.
- **Body-size bound.** The per-page rest cannot interrupt a parse, so it cannot bound one large page
  (~1.1 s at 333 KiB on the live drain's pipeline; about 400 KiB of table-dense text reaches 1 s).
  Parse time is linear in size, so a size cap bounds the stall. Options: skip-and-record (chosen: a
  gap that is visible, and closed by the page's next save or a run over the skipped pages); truncate (loses the links
  after the cutoff, silently — rejected); parse off-thread (the real fix, deferred with
  `worker_threads`). A table-aware guard (count of table-row lines) and skipping pages that contain
  tables are unnecessary once the parser pin removed the quadratic cost, and skipping them would
  silently lose link-bearing tables. The cap value is set in the performance-run decision below.
- **Pacing shape: rest proportional to work, per page.** Three shapes were compared. *A — cron tick
  with a time budget (about 250 ms) and a yield*: follows the `CronService` / page-bulk-export
  pattern and a tick is a natural checkpoint, but it needs two knobs, hits node-cron's 1 s floor and
  dropped ticks (so an overlap guard), delivers one burst per second, and is a second pacing design
  next to the live drain. *B — sleep proportional to work per slice (about 50 ms of work, then a
  multiple of it)*: exact duty and evenly spaced short bursts, but a slice accumulator and a second
  knob, stalls up to the slice length on small pages, and custom loop code. *C — sleep proportional
  to work per page, as the live drain does*: chosen. One setting (the duty), the longest stall is one
  page, the rest calculation is shared with the drain, and it is the same design as the drain.
  Costs: about one timer per page (negligible here; the 1 ms timer floor makes the duty slightly
  under target on tiny pages), the drain's handler cannot be reused as is because the backfill needs
  its own step over the in-memory path→id map, and a separate checkpoint cadence is needed. None of
  A, B or C bounds one large page; the body-size cap does. Long rests after a large page are
  harmless.
- **Trade-offs**: backlinks are incomplete for pre-existing pages until the job finishes
  (acceptable per 4.2 — completeness only required *after* completion; new edits index through the
  live listener). In-process means the parse still shares the one JS thread; the duty cycle bounds
  but cannot remove that contention — only `worker_threads` could, which GROWI lacks (deferred).
- **Delivery decision**: throttled (one pass at 25% duty); started by an administrator from the
  admin settings with a scope (all pages, the newest N, or pages edited after a date), the same
  on-prem and on GROWI.cloud, bounded on cloud by the per-app limits only. The mechanism and
  settings are in design.md's Delivery decision; the reasoning behind them is here:
  - *Admin-started, no start env variables*: an upgrade has never run a heavy job and admins do not
    expect one, so nothing starts on its own. Alternative rejected: an on-prem opt-in env flag,
    which leaves an admin who never sets it with no backfill and gives the admin no say in scope; a
    start control with a scope fixes both, so there is no auto-start flag, start window or
    scope-limit env value.
  - *Coverage recorded as a cutoff (`coverage` + `coveredSince`)*: every scope is an `updatedAt`
    boundary (`maxPages` is the boundary at the Nth newest page), so "what is done" is one date,
    and "all pages done" is a run with no lower bound that reaches the end of its walk, with no
    need to detect the oldest page. A second run then walks only the gap. A run moves `coveredSince`
    only on completion: the walk is in `_id` order, so a stopped run has no clean cutoff, and the
    progress marker (an `_id` position that resets each run) cannot define an `updatedAt` range. A
    marker and a coverage cutoff therefore both exist, with different lifetimes.
  - *Control document, not a config key, holds the completion state*: completion is written by the
    job, not edited by an operator, the document already is the status surface and the tick reads
    it directly, and a copy in config could disagree with it. If the document goes missing, the boot
    upsert recreates it as "not started", and a rerun is harmless because the upsert is idempotent;
    reconstructing "complete" from `pagelinks` is not possible (a page without links has no rows).
  - *The start poll runs only while a run is outstanding.* Alternative rejected: scheduling the poll
    whenever coverage is not `all`. Every app would then poll the job document once a minute from
    the upgrade on, including apps whose admin never starts a backfill, and keep polling after a run
    reached `all` until the next restart; on GROWI.cloud every app shares one MongoDB, so that is a
    `findAndModify` a minute per app, indefinitely.
    - *Removing the poll was considered*, with runs started only by the admin endpoints and at boot.
      It was rejected because nothing then takes over a run whose owner dies after the other
      instances have booted. During a rolling deploy the new pod boots while the old one still
      renews its lease, so the new pod's boot claim fails; the old pod is then killed mid-run, and
      no instance checks again once the lease lapses. A run on a large wiki is paced to take hours,
      so overlapping a rollout is the expected case, and the admin would only see a progress bar
      that stopped moving. A takeover needs something that checks again after the lease runs out.
    - *Kept, gated on the job's status*: boot schedules the poll only while a run is outstanding
      (`requested`, `running`, or `failed` with a retry due); Start and Resume start it in their own
      process and claim at once; a tick that wins nothing stops the poll unless a run is still
      outstanding. An app that never starts a backfill, or has finished it, sends nothing. The cost
      is one primary-key `findAndModify` a minute per polling instance while a run is outstanding,
      small next to the run's own per-page writes. The poll may stop itself once a run ends because
      the endpoints start it again on Start or Resume.
    - *Accepted gap*: only an instance whose poll is running takes a run over. If the owner
      disappears without a restart (scale-in) and no other instance has a poll, the job stays
      `running` until some instance restarts, or until the admin uses Stop (which sets `stopped`
      directly on an expired lease) and Resume. A `requested` job is left the same way if the
      instance that received the Start disappears before its claim. The common cases, a rolling
      deploy or a restart, are covered, because the new process boots with the run outstanding.
  - *A failed run is retried three times with a growing delay, then left for the admin.*
    Alternative rejected: claiming a failed run again on the next tick, every minute with no cap — a
    run that fails the same way each time would retry forever, and each retry rebuilds the in-memory
    path map for every page. The failure schedules a retry at 5, 15 then 30 minutes, and after the
    fourth failure in a row the job stays `failed` until the admin resumes it. Three retries over
    about 50 minutes ride out a failover or a short outage; a fault that outlasts that is one the
    admin should see.
    - *The count and the retry time live on the job document, not in the process*
      (`failedAttempts`, `retryAt` on the database clock). Alternative rejected: a retry timer inside
      the failing process. With the poll kept, storing the schedule on the document means the poll
      does the retry, so any polling instance takes it over when the failing one dies while waiting;
      an in-process timer would leave the job `failed` until the admin resumed it. Storing it also
      keeps the cap across restarts (an in-process count would give each restart a fresh round),
      lets the admin settings tell "retrying at T" from "retries used up", and needs no timer to
      clear at shutdown. The cost is two fields and a poll that keeps ticking during the wait.
    - *The cap counts failures in a row with no progress between them*: the first checkpoint after
      a claim resets the count. Counting per run would end a run that failed twice early, then
      progressed for hours, at its first late failure, though the late fault is unrelated to the
      early ones. A run fails only on a fault outside the per-page retry (the database unreachable
      at a checkpoint or batch read, or a bug), so a deterministic fault never passes a new
      checkpoint and still reaches the cap. A fault that strikes just after every checkpoint would
      not, but every retry then saves progress, so the run still ends.
    - *A run that fails while a Stop is pending is not retried*: the retry would only claim the job
      to stop at its first checkpoint, after rebuilding the path map.
  - *A job document missing at runtime is recreated by the admin endpoints*: nothing in GROWI
    deletes it and GROWI-to-GROWI transfers exclude it, so it disappears only by an operator's hand
    (or a restore into a running server). The endpoints run the boot upsert before reading or
    writing, so the state reads "not started", as after a restart. Alternative rejected: reporting
    it as missing and asking for a restart. Not needed, because the endpoints start the poll
    themselves, so a recreated document's request is claimed whether or not a poll was scheduled at
    boot.
  - *Start, stop and resume are audited*: a full backfill loads the database for hours, on
    GROWI.cloud a shared one, so who started or stopped it and when is what an admin or support
    looks up afterwards. The repo already audits the comparable admin-started jobs
    (`ADMIN_SEARCH_INDICES_REBUILD`, `ADMIN_PAGE_TREE_REPAIR`), and its activity-recording rule
    expects non-GET apiv3 routes to record. The scope is left out of the row, as the rebuild
    records no detail either.
  - *Stop and resume are part of the design*: with admins starting the job, a long run on a large
    wiki needs a way to be interrupted that is not a restart. It is cheap because resume is the
    crash-recovery path (marker saved only after a page's rows are written, idempotent upsert, so at
    most one checkpoint interval is redone). Its edges are recorded in design.md: a stale flag
    cleared at claim, cancel of an unclaimed request, the claim released on stop, and a stop on a
    run with an expired lease. A stop changes no coverage.
  - *Counts are computed on read, except the run total*: the admin sees processed of `runTotal`
    while a run is active and "about N older pages are not included" after a partial run.
    `runTotal` is counted once at the first claim so the progress bar does not move; the
    not-included count is computed when the state is read because a stored figure would go stale as
    pages are created and edited. The `updatedAt` index serves the count. The numbers are worded as
    approximate. The walk's page filter is defined once so a page the backfill skips cannot be
    counted as remaining forever.
  - *A status line stays after completion*: the date-scope controls are hidden when coverage is `all`, but one
    line ("indexed for all pages, completed <date>") remains, so an admin who comes back can tell
    finished from missing. The server rejects the start independently of the UI.
  - *Unconditional auto-start was rejected for cloud*: apps share one MongoDB, a duty cycle bounds
    per-instance load only, so a fleet starting together has no aggregate cap. Auto-starting on
    update is rejected for the same reason: the release updates a few apps at a time, so concurrent
    backfills would scale with the run duration, and nothing bounds that.
  - *One pass at one duty, no recent-first phases.* Alternative rejected: walking recent pages
    (edited within a year) at 25% duty, then older pages at 10%, with a stored `recentCutoff` so the
    two sets do not shift across restarts. The phases only order the work; scope and coverage
    already bound it. An administrator who wants recent pages first runs a recent scope first and
    then a wider one, and the second run walks only the gap (`coveredSince`). A lower duty for old
    pages only stretches the same work over more time: it lowers the peak per app but not the total
    load, and it lengthens the window in which apps overlap. The duty protects the app's own event
    loop, and one value does that.
  - *Per-app load is not bounded by the duty alone*: if the rest were set from parse time only, the
    body read and the writes would be free. By estimate, a 5 ms page at 25% duty would rest ~15 ms
    (~40 pages/s per app) and a 1.3 ms note would run 100+ pages/s, so lowering the duty barely
    lowers the database load for small pages. Hence the charge covers the whole page cycle, a
    page-rate floor bounds the operation rate directly, and the performance run measured the
    database side (operations/s, writes, oplog) that the event-loop and live-request numbers do not
    show (see the performance-run decision below).
  - *GROWI.cloud: the same control as on-prem, bounded by the per-app limits (candidate 3, chosen).*
    Showing the control on cloud lets customers start backfills at arbitrary times, outside any
    start window, and many customer admins starting full backfills together load the shared cluster
    at (apps × duty). Candidate 3 relies on the per-app limits (the whole-page-cycle charge, the
    page-rate floor and the duty), which the performance run found sufficient, so no latency
    backoff was added. It needs no infra work and does not limit what a customer can do. The
    rejected candidates:
    - *(1) A uniform start window*: every app gets the same window and derives its own start offset
      from a hash of its app id, anchored to its first boot of this version. Rejected: it spreads
      starts but does not cap concurrency, and says nothing about how long each app runs.
    - *(2) A scope bounded by infra config* (for example the last year, or the last 10,000 pages):
      cuts total work and the overlap window, but means a full backfill is not available on cloud,
      and stable, rarely edited pages that link to others are skipped until someone edits them.
    - *A start flag in the job document set by infra, or per-app / per-wave env values*: manual wave
      control is repeated infra work per release, which GROWI.cloud operations must not take on;
      per-app values must be maintained and need a restart per wave.
    - *Fixed time slots by app index, waves tied to staged releases, or a scheduled absolute start
      time*: fleet-sized total time, and a slow backfill overlaps the next slot.
    - *A control-plane permission endpoint or a shared lease*: the only options with a real
      concurrency cap, but infra would have to build them or tenants would share state. Revisit
      only if the per-app limits prove not enough in practice.
    - *Precedent*: a past fleet-wide index pre-creation was run by hand in small batches with load
      checks between them. That is the repeated manual work the backfill must avoid, and a
      `createIndex` (seconds to minutes, database-side only) is no safety argument for a job that
      parses markdown in the app for minutes to hours.
  - *Also considered, not adopted*: lazy backfill on page view (cannot work for backlinks, which
    come from other pages' bodies); an infra-run external script that parses pages (the parse needs
    the app's extractor); a latency backoff (the performance run found the fixed limits sufficient;
    see the performance-run decision). A candidate to add later: reading bodies with
    `secondaryPreferred` (backfill tolerates stale reads, not verified against the cluster).

### Decision: backfill pacing defaults and per-app limits after the performance run

- **Context**:
  - The backfill's cap, page-rate floor, checkpoint cadence and lease, and two further choices —
    batching the I/O and adding a latency backoff — were settled by one performance run.
  - The success numbers were agreed before the run (all at 45k pages and the defaults):
    - duration under 40 min;
    - no single stall over 1 s at the cap, and event-loop p99 under 50 ms;
    - about 60 commands/s per app at 20 pages/s;
    - live-read p99 at most 2× the no-job baseline;
    - resolver growth under 50 MiB.
  - The measurements are below; how to reproduce them is in design.md, "Test approach and manual
    verification".
- **Findings that drove the decisions**:
  - **The 40-minute figure was arithmetic, not a requirement.**
    - It came from the floor alone: 45k ÷ 20 pages/s = 37.5 min.
    - At 25% duty the duty binds first on typical pages: 11.5 pages/s, 65.3 min.
    - Requirement 4.2 asks only for completeness once the job finishes.
    - The run's prediction grid (duty × floor) shows the settings under 40 min trade against other
      bounds. A floor of 25–30 raises the per-app database ceiling to 77–92 commands/s. Duty at or
      near 100% raises the live tail: page-read p99 was 0.9 s at full speed. The 40–50% duty
      points were not measured for live reads.
  - **Table-dense bodies cost more per KiB through the whole page cycle than parse alone.**
    - Near the cap they cost 3.5–4.2 ms/KiB, against 2.5 ms/KiB parse-only. So 256 KiB stalls for
      1.0–1.3 s, not the 0.65 s a parse-only estimate gives.
    - The longest stall runs 1.2–1.4× the mean cycle.
    - A maximum taken from 10 samples moves by about ±13% between runs: six runs at 256 KiB gave
      0.99–1.29 s.
  - **The relative live-read bound is unreachable at any duty that finishes in hours.**
    - Reads wait behind the synchronous part of the page cycle in progress. With a 9 ms baseline,
      "p99 at most 2×" lets under 1% of reads wait over 9 ms. The 45k run's cycles put that share
      at up to about 14% at 25% duty. About 2% duty would meet it, at about 14 h for 45k pages.
    - The median did not rise; the tail did, by 153 / 186 ms at the 45k p99.
    - The p99 depends on the share of run time spent on the 20 near-cap pages. That share was
      0.47% at 45k pages and 2.05% at 10k pages, where the p99 reached about 0.5 s. The 10k run
      was also the heap-capped one.
  - **The resolver's memory is small, and the heap peak was garbage.**
    - The resolver retains about 18 MiB at 45k pages (about 430 B/page with 31-character paths, heap
      plus external) and loads in about 150 ms. Longer real paths and empty or trashed pages scale
      it linearly.
    - Uncapped, the job's window peaked at 1.1 GiB of heap: uncollected garbage from parsing large
      bodies. Under a 1 GiB container's heap (`--max-heap-size=614`, as the entrypoint derives it),
      the heap levelled at about 375 MiB, with no out-of-memory error, and the page cycles stayed
      within about 5% of the uncapped run's (one 10k run).
  - **Database load per app.**
    - 3.06 commands/page, so 61/s at the floor. The 45k run averaged 35/s.
    - About 2.4 KB of oplog per page (about 30 KB/s), about 1.5 min per 1,000 pages: about 4–5 min
      for most wikis (under 3k pages), about 30 min at 20k and about 65 min at 45k.
    - Replication delay was not measured: the devcontainer's replica set is a single node.
  - **Overlap on the shared cluster (estimate).** N backfills running at once cost about N × those
    rates. Average concurrency is `apps × average duration ÷ window`, with an average run of about
    10 min (most wikis under 3k pages, a few 8k–45k). Random clumping puts the peak above the
    average, and nothing caps N. For scale, 5 overlapping runs cost at most about 300 commands/s and 150 KB/s of
    oplog. The cluster's headroom was not measured.
- **Decisions**:
  - **Cap 160 KiB** rather than 256 KiB.
    - The longest stall drops to about 0.76 s. That is about 25% below 1 s on the measuring machine,
      and roughly 10–15% for a slower host once the ±13% run-to-run spread is allowed for.
    - 192 KiB passed at 0.96 s with no room. 128 KiB gains little more (0.71 s).
    - **Its cost:** a byte cap is a proxy for parse time and also skips long text. Text costs about
      3× less per KiB than table-dense bodies through the page cycle (about 1.1 against 3.5–4.2
      ms/KiB), so a 195 KiB text page would stall for only about 0.22 s, yet it is skipped. In the
      assumed mix that is the 1% "huge" class.
    - No real page-size data was available, so the real share is unknown. Each run counts its
      skipped pages and logs each with its size, so the first real runs show it, and the cap is
      tunable.
  - **Duty 25% and floor 20 pages/s are kept.** The duration figure is the measured one: about 1.5
    min per 1,000 pages, 65 min for 45k (with the 256 KiB cap; about 58 min at 160 KiB on the same
    mix). Every faster setting spends a bound that held.
  - **The live-request cost is accepted and documented** (design.md, "Accepted cost to live
    requests"), not bounded by a new target picked after the result. Off-thread parsing remains the
    fix that removes it, and it stays deferred.
  - **Batched I/O is not adopted.** The floor already bounds the command rate. Batching would not cut
    the documents or oplog written.
  - **No latency backoff.** The fixed limits suffice per app, and a slower database never raises an
    app's demand. The charged time is the whole page cycle, database round trips included (the
    batch read and the checkpoint writes are not charged). Below a 12.5 ms cycle the floor holds the
    interval at 50 ms whatever the database's speed, so the rate stays at 20 pages/s — the regime of
    small pages, which sits at the 60 commands/s ceiling. Above 12.5 ms the duty takes over, and
    slower round trips lengthen the rest in proportion: 3× the cycle at 25% duty. A separate latency
    signal would add a backoff only in the floor regime. Revisit only with evidence of cluster-wide
    pressure while many backfills overlap.
  - **In-memory resolution stays.** It retained 18 MiB at 45k pages.
  - **Checkpoint cadence and lease confirmed.** The longest checkpoint gap was 12.2 s, against a
    60 s lease.
- **Not chosen**:
  - Raising the duty to 40–50%, with or without a higher floor, to meet 40 min. Each predicted
    setting under 40 min raises the database ceiling or the live-request tail. It was not measured
    for live reads.
  - Replacing the 2× live-read bound with an absolute one. No independent latency target exists, and
    choosing a number after seeing the result would only fit the result.
  - A 192 KiB cap. It passes on this machine with no margin, and cloud vCPUs are likely slower.
  - Keeping 256 KiB. It skips almost nothing, but its 1.0–1.3 s stall breaks the agreed bound.
  - A cost estimate made before parsing from the body's table content, which would keep long text
    and skip only pages predicted to stall. It is deferred: without real page sizes, the share of
    text it would save is unknown, and it needs a code change and a new run.
- **Revisit when**:
  - the skipped-page counts of real runs show the 160 KiB cap skips a meaningful share of pages
    (then the table-content cost estimate above);
  - many backfills overlap on the shared cluster and its load shows pressure (then batching or a
    latency backoff);
  - users report slowness during backfills (then off-thread parsing).

#### Measurements

**How it measures.** It drives the real `PageLinkBackfillCron` (claim → paced loop) on the real
clock, with production's pacing resolution. Pages and revisions are seeded with `insertMany`.
- Each dataset places 26 table-dense bodies: 20 just under the cap, and 6 at 1×, 2× and 4× over it.
- The body mix is assumed, not tenant data. *typical* is 60% 1 KB, 25% 5 KB, 10% 30 KB, 4%
  table-heavy 20 KB and 1% 200 KB, averaging 7.9 KB. *tiny* is 120 B with one link.
- Live traffic is an open-loop probe at 10 reads/s, free of coordinated omission. It alternates a
  guest page read (page plus body) with `findBacklinks` on a hub with 2,000 inbound links.
- Environment: i7-12650H (16 threads), Node v24.15.0, MongoDB 8.2.9, single-node `rs0`,
  `micromark-extension-gfm-table` 2.1.2.

| Criterion (agreed before the run) | Measured, 45k typical pages with a 256 KiB cap | Verdict |
|---|---|---|
| Duration: 45k pages under 40 min | **65.3 min** (11.5 pages/s, achieved duty 23.4%) | ❌, figure replaced |
| Event loop: no single stall over 1 s at the cap, table bodies included | **1,020 ms** at 256 KiB; **755 ms** at 160 KiB in the sweep below, and 758 ms on the confirmation run at the new default | ❌ at 256, ✅ at 160 |
| Event loop: p99 under 50 ms | 4.8 ms at 1 ms resolution / 43.3 ms at Node's default 10 ms | ✅ |
| Database: about 60 cmd/s or less per app at 20 pages/s | 3.06 cmd/page, so **61 cmd/s at the floor**. The run itself averaged 34.6 and peaked at 47.4 (10 s windows); the tiny run peaked at 59.3 | ✅, at the bound |
| Live reads: p99 at most 2× the no-job baseline | page read **153 ms** vs 8.5 ms; `findBacklinks` **186 ms** vs 50 ms; p50 did not rise | ❌, accepted |
| Memory: resolver growth at 45k pages under 50 MiB | **18.3 MiB** retained (heap + external, 426 B/page; load 146 ms) | ✅ |

Over the 45k run, p95 rose from 7 to 32 ms for a page read and from 39 to 55 ms for
`findBacklinks`; the slowest read took about 1 s. The baseline median sat slightly above the job
window's, which points at a baseline measured without warm-up.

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
| **160 KiB (default)** | **755 ms** (758 ms on the confirmation run at the new default) | 606 / 567 ms |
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

Under the cap the heap levels off, nothing runs out of memory, and per-profile page cycles stay
within about 5% of the uncapped runs. A 512 MiB container was not measured.

The 10k run's live-read p99 (445 / 527 ms) was higher than the 45k run's, because the 20 near-cap
pages take about 2.05% of a 10k run's time against 0.47% of a 45k run's, so the p99 falls inside
their stalls. That run was also heap-capped, which is a confound. During a backfill, a wiki's
live-read p99 therefore depends on how many pages it has near the cap.

**Caveats:**
- Local mongod round trips are close to zero and the WiredTiger cache is warm, so cloud runs will
  be slower.
- The live reads skip HTTP/Express, so a real page view has more chances to wait than the probe.
- The baseline p99 rests on about 600 samples per kind, with no warm-up.
- The event-loop p99 is sample-weighted: one sample per stall against hundreds per idle second.
  The 10 ms-resolution values include the 10 ms interval itself (the idle p50 reads 10.1 ms).
- The resolver loads every page document, empty and trashed ones included. The seed has neither,
  and its paths average 31 characters.
- **Open input:** real page sizes, which were not available. Until real runs report their skipped
  counts, the share of pages the 160 KiB cap skips and the duration for a given wiki remain
  estimates.

### Decision: record skipped pages and let the admin run over them

- **Context**: with only a per-run count and a log line, a page skipped by a run was lost. Coverage
  still reached `all`, so the index read as complete, yet no later run reached the page: it sits
  inside the coverage boundary, and Start was refused at `all`, so raising the cap and re-running did
  not help either. Only its next save indexed it.
- **Decision**: design.md, "Skipped pages and the run over them". The options were settled in PR
  #12461, except the done rule: that PR chose `updatedAt > skippedAt`, and the page's revision
  replaced it (the reasons are in design.md).
- **Alternatives rejected**:
  - **An "ignore the cap" flag on the date scopes.** It would allow `all` pages with no cap, each
    page free to stall for seconds, which the small-run limit exists to prevent. On the `skipped`
    scope alone the request cannot be built.
  - **Coverage held short of `all` while an entry remains.** Coverage is a date boundary the
    date scopes walk from; a page left over inside it is a different fact, and mixing the two
    would make a date-scope Start walk the whole covered range again to reach a few pages.
  - **Ids only, every skip treated the same.** The run could not tell the kinds apart: without the
    opt-in it would read every over-cap body again only to skip it again, and the 100 limit would
    have to count failed pages, so a few failures could block the opt-in.
  - **Removing ids only in the run over skipped pages.** A page saved meanwhile is indexed by the
    live path but keeps its id: the count stays high, an `over_cap` id may never leave if the
    admin never opts in, and an opted-in run re-parses an already indexed large body.
  - **Removing the id on the save path** (a filtered `$pull` at the end of each drain). It is exact,
    but costs about one extra database call per save, for as long as the feature exists, on every
    wiki, to cover a rare case. An in-memory "no entries" flag cannot skip it: the backfill poll
    stops once no run is outstanding, and with several instances a run on one adds entries the
    others never see. The read-time done rule costs nothing on saves and keeps the loop the only
    writer.
  - **No stored work-set bounds, a resume taking "whatever is left".** It would recompute the 100
    oldest over-cap entries on each resume or retry, so one run could walk more than 100, and a page
    that failed again inside the run would be retried again.
- **The panel does not report skipped pages.** Only the admin settings show them (4.12), because a
  reader can neither act on a wiki-wide number nor tell whether the page they are reading is
  affected. Reporting them in the panel was also rejected for what it costs every page view:
  - An exact answer needs the done rule: the whole array read and one page query with a clause
    per entry. The entries are not bounded to tens: done ones leave only at the first claim of a
    run over skipped pages, which waits for an admin to start it, and `over_cap` ones leave at
    most 100 per opted-in run.
  - "The entries are non-empty" is cheap but wrong: once every skipped page has been saved, the
    notice stays until an admin clears the records. Keeping a stored flag exact needs the save path
    to remove entries, rejected above.
  - Where the admin never runs the opt-in, the notice would never clear, and a notice every reader
    sees on every page with nothing to do about it teaches them to ignore the coverage notice too.

### Decision: an uncapped parse is tried once per run, recorded before it starts

- **Context**: the heap an uncapped parse needs. `extractInternalLinkPaths` on table-dense bodies
  (`buildCapBody`, shape `many`), as the smallest `--max-heap-size` the parse completes under, minus
  the ~31 MB a 4 KiB body needs (Node 24, one run each):

  | body | heap | parse time, no heap limit |
  |---|---|---|
  | 160 KiB | ~96 MB | 0.6 s |
  | 640 KiB | ~430 MB | 2.3 s |
  | 1 MiB | ~730 MB | 3.5 s |
  | 2 MiB | ~1.5 GB | 7.8 s |
  | 5 MiB | ~3.2 GB | 26 s |
  | 10 MiB | over 4 GB | – |

  - About 0.6–0.7 MB per KiB, almost all of it micromark's event list for the GFM table
    construct, alive only during the parse. At 640 KiB the same body needs 464 MB with the table
    extension and 71 MB without it, a prose body 35 MB, and the finished tree is ~13 MB. So the
    heap follows the number of table tokens, not the byte count.
  - Upstream: micromark/micromark#271 (finished tokenizers kept alive until the tree is built;
    its patch is reported to raise the largest table that parses under a fixed heap by ~1.4×) and
    #243 (peak memory in `EditMap.consume`) were open, with no maintainer response, in December 2026.
  - So an opted-in run can take a small-heap process down on one page. A crash is not a failure, so
    without a record the poll would take the run over, resume from the last checkpoint and parse the
    same page again, until an admin pressed Stop.
- **Decision** (design.md, "Skipped pages and the run over them"): such a page is tried once, with
  its entry recorded again right before the parse. One crash per such page per run remains possible,
  and the admin's help text says so. The one attempt covers the body read and the row writes too, so
  a transient database error records such a page `failed`; the next run records it `over_cap` again
  without parsing it.
- **Alternatives considered**:
  - **Drop the opt-in.** Its premise was a bounded total stall; memory, not time, is what a single
    page can exceed. Kept for now: the cost is at most one restart per page per run, and the admin
    chooses to take it.
  - **A byte ceiling on the uncapped parse.** The heap follows table tokens, not bytes, and the
    headroom depends on the deployment, so no single byte value is both safe and useful.
  - **Parsing off the main thread** (a worker with `resourceLimits`) would bound both the stall and
    the memory; it stays deferred with the rest of off-thread parsing.

### Decision: recognize permalink (`/{id}`) and same-wiki absolute-URL link targets

- **Context**: Requirements 1.9–1.11 and 5.4 extend recognition
  to links written as page **permalinks** (`/{pageId}`) and to **absolute URLs** whose host is
  this wiki. Requirement 1.3 redefines "external" as *different-host* absolute URLs, and 1.6 extends
  self-link exclusion to a page's own permalink.
- **Sources Consulted**:
  - `packages/core/src/utils/page-path-utils/index.ts` (`isPermalink` = `isValidObjectId(path.substring(1))`,
    `restrictedPatternsToCreate` / `isCreatablePage`)
  - `packages/core/src/utils/path-utils.ts` (`removeHeadingSlash`)
  - `packages/core/src/utils/objectid-utils.ts` (`isValidObjectId`)
  - `apps/app/src/components/ReactMarkdownComponents/NextLink.tsx` (`isExternalLink`:
    `new URL(siteUrl ?? 'https://example.com')`, compares `baseUrl.host !== hrefUrl.host`, uses
    `hrefUrl.pathname`; `useSiteUrl()`)
  - `apps/app/src/services/renderer/rehype-plugins/relative-links.ts` (skips `isAbsolute(href)`
    and anchor links; resolves relative hrefs against `pagePath`)
  - `apps/app/src/server/service/config-manager/config-definition.ts` (`app:siteUrl`, env `APP_SITE_URL`,
    default `undefined`)
- **Findings**:
  - `isCreatablePage('/{objectid}')` returns **true** (a bare ObjectId matches none of the restricted
    patterns), so a resolved permalink path survives the extraction gate and needs no special keep-rule.
  - `relativeLinks` **leaves absolute `http(s)://` URLs untouched**, so the extraction collector must
    classify absolute hrefs itself (host vs. `app:siteUrl`), mirroring `NextLink.isExternalLink`.
  - The renderer resolves relative links against the linking page's *directory*, and
    `isPermalink` matches only an exact `/{id}` path — so `./{pageId}` is a permalink only from a
    top-level page. Requirement 1.9 therefore keys recognition off the **resolved absolute path**
    rather than promising the `./{pageId}` syntax (a requirements clarification, not a design
    workaround).
- **Selected Approach**:
  - `resolveToPageIds`: permalink branch first — inputs where `isPermalink(toPath)` are resolved by
    `_id` in their own query; no path lookup or redirect-following. Such rows are `_id`-stable
    and rename-immune (5.4).
  - `extractInternalLinkPaths(markdown, pagePath, siteUrl?)`: classify each `a[href]` — absolute URL kept
    as `url.pathname` iff `siteUrl` set and same host (1.10); dropped otherwise / when `siteUrl` unset
    (1.3, 1.11); `siteUrl` is an injected param (function stays pure; the service reads `configManager`).
  - Self-permalink exclusion (1.6): drop at sync any resolved row where `toPage == fromPage` (the path
    self-link is still dropped cheaply in extraction).
  - Backfill: permalink resolution is an **id-existence check** against the `{path→_id}` map's values,
    not a path lookup.
- **Rationale**: keys recognition off the resolved path (robust to authoring form), reuses GROWI's own
  `isExternalLink` host rule for consistency with what the renderer/UI treat as internal, and keeps the
  pure extractor config-free. No schema change — `toPath`/`toPage` already model id-stable edges.
- **Trade-offs**: absolute-URL recognition requires `app:siteUrl` to be configured (1.11); host (not
  origin) comparison ignores scheme/port, matching `NextLink`.

### Decision: a share-link view hides the Backlinks tab

- **Decision**: with `shareLinkId != null` the Backlinks tab is hidden in `PageAccessoriesModal` and
  the navbar entry is disabled.
- **Rationale**: a share link grants access to one page, not to the link graph around it.

### Decision: `decodeURIComponent` runs on the pathname before `normalizePath`

- **Decision**: `extractInternalLinkPaths` percent-decodes `url.pathname`, then normalizes. A link
  whose path has malformed escapes throws on decode and is dropped.
- **Rationale**: stored page paths are decoded, so non-ASCII paths only match when decoded first.

### Decision: no `{toPage, fromPage}` compound index

- **Context**: `findBacklinkSources`' `distinct` runs `FETCH <- IXSCAN`, not a covered
  `DISTINCT_SCAN`, because its key (`fromPage`) is not in the index it rides (`{toPage}`) — so Mongo
  opens each matching row to read one field. A `{toPage, fromPage}` compound makes the query
  covered.
- **Measurement** (205k rows; `measurements/b21-index-cost.mjs` reproduces it — it uses its own
  database, runs every measurement A/B/A′ to separate an effect from drift on a shared box, and
  reads storage with no writes in between, since growth of the existing indexes would otherwise be
  attributed to the new one):

  | | 2 indexes | + `{toPage, fromPage}` | |
  |---|---|---|---|
  | storage | — | **+3.2 MiB** (~16 B/row; ~150 MiB at 10M rows) | modest |
  | per-save write (10 links) | 6.05 ms | **6.04 ms** | no measurable cost |
  | `distinct`, 1 row per source→target | 7.3 ms | **10.1 ms** | **44% worse** |
  | `distinct`, 3 rows per source→target | 13.3 ms | **9.0 ms** | 39% better |

- **Selected Approach**: not added — because it makes the common case slower, not because it costs
  too much. `DISTINCT_SCAN`'s advantage is skipping duplicate keys; when each source links a target
  once, every `fromPage` under a `toPage` is already unique, so there is nothing to skip and the
  wider index is pure overhead. It pays only when a source links the same target several ways (path
  + permalink + anchor all resolving to one page).
- **Revisit when** real wikis turn out to average ≥2 rows per source→target pair; measure that
  first, with the script above. A `{toPage, fromPage}` index also cannot serve `toPath` alone, so it
  could not replace `toPath_1`.

## Risks & Mitigations

- **Index lag after save** (listener is async, not awaited) — Mitigation: acceptable for v1
  and identical to search indexing; document the window. Durable queue / off-thread parsing deferred
  (the in-process coalescing drain below is not that).
- **Write-side CPU burst** (many saves close together parse full bodies back-to-back on the single
  JS thread) — Mitigation: coalesce via an in-process `Set<pageId>`, drained under a duty cycle; same-page
  saves collapse, distinct-page parses are spread over time. Naturally low-pressure given no autosave
  and one-event-per-shared-Yjs-doc. See the coalescing decision above (requirement 3.5).
- **Trashed source pages** — the shared viewer filter does not exclude them. Mitigation: an explicit
  non-trashed condition on the backlink-source query.
- **Backfill on very large wikis** — Mitigation: online throttled `CronService` job (not a
  boot-blocking migration); in-memory `{path→_id}` resolution; keyset batches +
  idempotent raw-command upserts (`pagelinks` is Prisma-only, no `Model.bulkWrite`; see design.md); resumable
  progress marker; atomic Mongo claim with a renewed lease for multi-instance and crash recovery. See the
  backfill decision above.
- **Backfill CPU contention with live traffic** (single JS thread) — Mitigation: a rest
  proportional to the work after every page (duty cycle), so a stall is at most one page;
  conservative default; admin-tunable. The remaining tail on the instance running the job is
  measured and accepted (performance-run decision above). Full elimination needs
  `worker_threads` (deferred, no infra).
- **Redirect record accumulation** — Mitigation: none required for correctness (`$graphLookup`
  handles depth); note for future cleanup.
- **Pipeline cost per save** — Mitigation: run a trimmed processor (link plugins only, skip
  sanitize/katex/math) since we only need resolved anchors.

## References

- `apps/app/src/server/models/page-tag-relation.ts` — model precedent (schema/index/statics)
- `apps/app/src/server/service/search.ts` — event-subscriber precedent
- `apps/app/src/server/models/page.ts` — viewer/grant filtering
- `apps/app/src/services/renderer/renderer.tsx` — shared remark/rehype pipeline
- `apps/app/src/server/models/page-redirect.ts` — `retrievePageRedirectEndpointsBatch` ($graphLookup),
  with `retrievePageRedirectEndpoints` as a single-path lookup over it
- `apps/app/src/pages/[[...path]]/page-data-props.ts` — the singular static's caller (page-view
  redirect banner); the resolution order there is what the link index must agree with
- migrate-mongo refs: `20220131001218-convert-redirect-to-pages-to-page-redirect-documents.js`,
  `20211227060705-revision-path-to-page-id-schema-migration--fixed-8998.js`
- `apps/app/docker/docker-entrypoint.ts` (`runMigration`) — migrations run synchronously at boot (blocking)
- `apps/app/src/server/service/cron.ts` — `CronService` base (node-cron) for background jobs
- `apps/app/src/server/service/page/index.ts` — `updatePage` emits `create`/`update` (explicit save only)
- `apps/app/src/client/components/PageEditor/PageEditor.tsx` — save triggers (Save/Ctrl-S); no autosave
- `apps/app/src/server/service/yjs/create-mongodb-persistence.ts` — Yjs state persists to
  `yjs_writings`, not a Page revision (collaborative typing does not emit `update`)
- `apps/app/src/features/page-bulk-export/server/service/page-bulk-export-job-cron/` — background
  job precedent (CronService + progress marker + in-progress check)
- `apps/app/src/server/service/search-delegator/elasticsearch.ts` — streaming bulk job
  with admin Socket.IO progress + GC-per-batch

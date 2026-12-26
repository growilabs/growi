# Requirements Document

## Project Description (Input)

### Who has the problem
GROWI wiki users — **readers** who want to discover related content and gauge a
page's importance, and **editors** who need to see what references a page before
they change, rename, or delete it. Administrators are also affected, since they
own large, aging wikis where reference integrity degrades over time.

## Introduction

This feature adds **Backlinks** to GROWI: on any page, a list of the other pages
that link to it ("what links here"). GROWI today renders a page's outgoing links
but offers no view of incoming links, so related pages drift out of awareness and
editors break references when they rename or delete pages.

Backlinks must reflect GROWI's existing behavior to be trustworthy: it must honor
the page grant/permission model (never exposing a page a viewer cannot read), stay
accurate as pages change through GROWI's normal lifecycle (create, update, move,
soft-delete to trash, restore, and permanent delete), and recognize the link
forms GROWI supports — standard Markdown links (`[text](/path)`), wiki-links
(`[[alias>/path]]`, where the link target is the part after `>`), raw HTML anchors,
page permalinks that identify a page by its ID (`/{pageId}`), and absolute URLs
whose host is this wiki's. The
requirements below describe the complete feature; the
order of delivery is tracked separately in the implementation backlog.

## Boundary Context

- **In scope**: presenting incoming links (backlinks) per page; recognizing
  links from a page's rendered content — Markdown links, wiki-links, raw HTML
  anchors, page permalinks (links by page ID), and absolute URLs whose host is
  this wiki's — that target internal pages; filtering by the viewer's read permission;
  keeping backlinks current as pages are created, updated, moved/renamed,
  trashed, restored, and permanently deleted; an administrator-started backfill for
  pre-existing pages, which can later index the pages it had to skip; indicating trashed/broken link targets.
- **Out of scope**: a wiki-wide health/analytics dashboard; outbound automation or
  webhooks; a visual link-graph; and any change to GROWI's permission model, page
  lifecycle behavior, or Markdown/wiki-link syntax.
- **Adjacent expectations**: the feature relies on — but does not own or modify —
  GROWI's page grant/permission model, its page lifecycle events
  (create/update/move/trash/restore/delete), its existing rename-redirect
  behavior, its Markdown and wiki-link parsing, its permalink convention (a page is
  addressable by its ID, `/{pageId}`), and its configured site URL (`app:siteUrl`,
  used only to recognize absolute links that point back to this wiki). It consumes
  these as they are.

## Requirements

### Requirement 1: View backlinks on a page
**Objective:** As a reader, I want to see which pages link to the page I am viewing, so that I can discover related content and judge the page's importance.

#### Acceptance Criteria
1. When a user views a page, the Backlinks feature shall display the list of other pages that link to it.
2. The Backlinks feature shall treat as a link any anchor (an `<a>` element) in the page's rendered content that targets an internal page, regardless of whether it was authored as a standard Markdown link (`[text](/path)`), a GROWI wiki-link (`[[alias>/path]]`, where the link target is the part after `>`), or raw HTML (`<a href="/path">`). Criteria 9–11 further define which link targets count as internal pages.
3. For the purpose of backlinks, the Backlinks feature shall ignore links that do not point to another internal page, namely: external URLs (absolute URLs whose host differs from this wiki's configured site URL host; scheme and port are not compared) and same-page jump links (links whose target is only a `#…` fragment within the current page).
4. Because links are recognized from rendered content rather than source text, the Backlinks feature shall not treat link-like text inside code spans or code blocks as a link.
5. When a single source page links to the viewed page more than once, the Backlinks feature shall list that source page only once.
6. The Backlinks feature shall exclude a page's link to itself — whether the link is authored by path or by the page's own permalink (page ID) — from that page's backlinks.
7. When no other page links to the viewed page, the Backlinks feature shall present an explicit empty state.
8. For each backlink, the Backlinks feature shall show the linking page's title and path, where the title is the page's title as derived from its path (the last path segment).
9. The Backlinks feature shall treat a link whose resolved target path is a page permalink — an absolute path of the form `/{pageId}` consisting of a page's ID — as targeting that page by its ID, regardless of the page's current path. Recognition is based on the link's resolved absolute path; because relative links resolve against the linking page's location, a relative form such as `./{pageId}` is recognized only when it resolves to `/{pageId}`.
10. When a link is an absolute URL whose host matches the host of this wiki's configured site URL (scheme and port are not compared), the Backlinks feature shall treat it as an internal link to the page identified by the URL's path component (query and fragment excluded).
11. When this wiki's site URL (`app:siteUrl`) is not configured, the Backlinks feature shall not treat any absolute URL as an internal link, because absolute URLs cannot be distinguished from external ones without a configured site host to compare against.

**Not covered by automated tests:** recognition is only as current as the shared renderer plugins
the extractor reuses — a link form the client renderer gains outside them goes unindexed, and no
test fails. Absolute URLs are recognized only for the configured `app:siteUrl` host, not for
alternate hostnames users may link with.

### Requirement 2: Permission-aware backlinks
**Objective:** As a reader, I want backlinks limited to pages I am allowed to see, so that the feature never reveals restricted content.

#### Acceptance Criteria
1. While a user is viewing a page, the Backlinks feature shall include only linking pages that the user is permitted to read under GROWI's page grant model.
2. If a linking page is not readable by the current user, then the Backlinks feature shall omit it from both the displayed list and any count derived from it.
3. The Backlinks feature shall not reveal the title, path, or existence of any page the current user is not permitted to read.
4. When a linking page's grant changes so that it becomes readable or unreadable for a user, the Backlinks feature shall reflect that change in what the user sees.

**Not covered by automated tests:** the tests prove that reads route through the shared grant
filter, not that the grant model itself is right. A future visibility setting that sits outside
`addViewerCondition` (as `security:disableUserPages` does; that one is applied here explicitly)
would leak through backlinks until it is added here too.

### Requirement 3: Backlinks stay accurate and performant as pages change
**Objective:** As a reader on a large wiki, I want backlinks to stay correct and load quickly as pages change, so that the feature is reliable at scale.

#### Acceptance Criteria
1. When a page is created, the Backlinks feature shall make its links appear as backlinks on the pages it links to.
2. When a page is updated to add or remove a link, the Backlinks feature shall reflect that change in the affected pages' backlinks.
3. When a page is deleted, the Backlinks feature shall no longer present that page as an active source of backlinks.
4. The Backlinks feature shall retrieve and display a page's backlinks in interactive time (under approximately one second) on wikis containing at least 100,000 pages.
5. While multiple pages are being saved within a short period, the Backlinks feature shall bound the impact of link extraction on server responsiveness — coalescing repeated saves of the same page into a single extraction run, and pacing extraction across concurrent saves — so that a burst of saves does not block live requests. (Extraction remains eventually consistent: the index trails a save by the coalescing window plus the paced extraction of the pages queued ahead of it, which after a large subtree operation can be much longer than one window.)

**Not covered by automated tests:** 3.4 is checked only by the opt-in read benchmark on synthetic
data, not in CI. For 3.5, a subtree drain (a rename or duplicate near the root) queues ahead of
unrelated saves, so the lag can far exceed the pacing window, and the live path's drain time is
unmeasured. An upsert that is given up after its retries, dropped by a restart, or stuck behind a wedged drain
leaves the page's rows stale until its next save; the backfill cannot reach such a page once its
range is covered.

### Requirement 4: Complete backlinks for pre-existing pages
**Objective:** As an administrator, I want backlinks to cover content that existed before the feature was enabled, so that backlinks are complete rather than only reflecting recent edits.

#### Acceptance Criteria
1. Where pages existed before the Backlinks feature was enabled, the Backlinks feature shall provide a process, started by an administrator, that makes the links within those pages discoverable as backlinks.
2. When the one-time process completes, the Backlinks feature shall present backlinks from pre-existing pages equivalently to backlinks created after enablement.
3. If the one-time process is run more than once, then the Backlinks feature shall not produce duplicate backlinks.
4. Where an administrator limits the process to pages edited after a given date or to the newest N pages, the Backlinks feature shall make backlinks from the pages within that limit equivalent to backlinks created after enablement, and shall indicate that backlinks from older pages are not included.
5. The Backlinks feature shall let an administrator, and only an administrator, start the process from the administration settings and choose its scope: all pages, the newest N pages, or the pages edited after a given date.
6. While the process is running, the administration settings shall show its progress and shall not allow another run to be started.
7. Where an earlier run covered only part of the pages, the administration settings shall show which pages are covered and shall let an administrator run the process again over a wider scope.
8. When backlinks have been built for all pages and no skipped page is recorded (4.11), the administration settings shall say so and shall not offer to start the process again; while a skipped page is recorded, they shall offer only the run over skipped pages (4.13).
9. While the process is running, the administration settings shall let an administrator stop it, and shall let an administrator continue a stopped run from where it stopped.
10. The administration settings shall show how many pages a running or stopped run has processed out of how many are in its range, and, where coverage is partial, approximately how many pages are not yet included.
11. When a run skips a page, because its body is over the size limit or because every attempt to index it failed, the Backlinks feature shall record the page and the reason, and shall keep the record across later runs until the page has been indexed, its content has been saved again since it was skipped, or it no longer exists, is in the trash, or is empty.
12. While a skipped page is recorded, the administration settings shall show how many pages are not indexed.
13. While a skipped page is recorded and no run is active, the administration settings shall let an administrator start a run over the recorded pages only, whatever the coverage.
14. Where an administrator opts in, a run over skipped pages shall also index the pages skipped for their size, ignoring the size limit, for at most 100 of them per run, oldest skip first; the administration settings shall say that the server may pause for a few seconds per large page while such a run works, and may restart where its memory is small; such a run shall attempt each of those pages at most once.
15. A run over skipped pages shall retry the pages skipped because indexing failed whether or not the administrator opts in to ignoring the size limit.

**Not covered by automated tests:** backfilled links do not follow redirects, so a link to a
renamed path reads broken until the next save. A run over skipped pages that ignores the size limit
can still crash a small-memory server once per such page. A recorded page counts as no longer
missing once its content is saved again, even if indexing that save failed too. A page created
during a run is missing from that run's path map, so links to it read broken until the linking page
is saved again. Load was measured for one app against a local single-node replica set; the cost of
overlapping runs is only an estimate. After a
scale-in, if no other instance is polling, the job stays `running` until an instance restarts or the
administrator stops it.

### Requirement 5: Link integrity when a page is renamed or moved
**Objective:** As an editor, I want links to a page to survive its rename or move, so that references are not silently broken.

#### Acceptance Criteria
1. When a page is renamed or moved, the Backlinks feature shall continue to associate pages that linked to the page's previous location with the page at its new location.
2. When a page that has descendant pages is moved, the Backlinks feature shall apply the same re-association to each descendant page.
3. If a reference cannot be automatically re-associated after a move, then the Backlinks feature shall surface it as a broken reference rather than silently discarding it.
4. Where a link identifies its target by page ID (permalink), the Backlinks feature shall maintain the association across the target's rename or move with no re-association step, because the page ID is stable across path changes.

**Not covered by automated tests:** redirect chains deeper than `REDIRECT_CHAIN_MAX_DEPTH` read
broken at save time. A page can coexist with a redirect at its own path (on a v4 install, or after
being renamed onto a redirected path); the link then resolves through the redirect, as page view
does. If the path update of a batch of moved
descendants fails partway, the pages it had already moved keep stale relative links until their
next save.

### Requirement 6: Broken-link handling on deletion
**Objective:** As an editor, I want links to deleted pages surfaced as broken, so that I can find and fix them rather than have them silently disappear.

#### Acceptance Criteria
1. When a page is moved to trash (soft-deleted), the Backlinks feature shall mark references pointing to it as pointing to a trashed, recoverable page rather than removing the relationship.
2. When a page is permanently deleted, the Backlinks feature shall mark references pointing to it as broken.
3. If a trashed page is restored, then the Backlinks feature shall return references that pointed to it to a normal (non-broken) state.
4. When an editor views a page that links to a trashed or permanently deleted page, the Backlinks feature shall indicate that the link target is trashed or deleted.

**Not covered by automated tests:** a link whose target is an empty page (reachable only through a
permalink naming its id) is never reported as trashed or broken. A delete reconcile that fails
every retry leaves orphan rows that nothing removes; they are filtered at read time.

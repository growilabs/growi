import type {
  Namespace,
  VaultInstructionOp,
  VaultInstructionPayload,
} from '@growi/core/dist/interfaces/vault';
import { isValidObjectId } from '@growi/core/dist/utils/objectid-utils';
import mongoose from 'mongoose';

import { VaultInstruction } from '~/features/growi-vault/server/models/vault-instruction';
import type { PageDocument, PageModel } from '~/server/models/page';
import loggerFactory from '~/utils/logger';

import {
  type Admission,
  createRenameGate,
  pathsAcrossRenames,
  type RenameGate,
  type RenameRange,
} from './rename-gate';
import { resolveRevisionId } from './resolve-revision-id';
import type {
  PageGrantState,
  VaultNamespaceMapper,
} from './vault-namespace-mapper';

const logger = loggerFactory(
  'growi:features:growi-vault:service:vault-dispatcher',
);

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Duration (in ms) within which upsert events for the same namespace are
 *  accumulated before being flushed as a bulk-upsert instruction. */
export const COALESCE_WINDOW_MS = 1000;

/** Minimum number of upsert events in a namespace within one coalesce window
 *  that triggers bulk-upsert coalescing instead of individual inserts. */
export const COALESCE_THRESHOLD = 100;

/** Maximum number of entries packed into a single bulk-upsert instruction. */
export const CHUNK_SIZE = 1000;

// ---------------------------------------------------------------------------
// Event types
// ---------------------------------------------------------------------------

/** The page fields the dispatcher reads. */
export type DispatchedPage = PageGrantState & {
  readonly _id: { toString(): string };
  readonly path: string;
};

/**
 * Represents a single-page lifecycle event emitted by PageService.
 *
 * `type`:
 *   - 'create' — new page persisted
 *   - 'update' — page body or metadata updated (ACL unchanged)
 *   - 'delete' — page deleted; pagePath contains the pre-deletion path
 *   - 'acl-change' — page saved together with its previous namespaces; the
 *     page is removed from those it left by the grant the rename gate reads,
 *     and handled like 'update' when it left none
 */
export type PageChangedEventType =
  | 'create'
  | 'update'
  | 'delete'
  | 'acl-change';

export interface PageChangedEvent {
  /** Type of change that occurred. */
  readonly type: PageChangedEventType;
  /**
   * The page as the event saw it. A delete or a grant change removes it at
   * this path; create, update and acl-change write at the path and by the
   * grant the rename gate reads, and use these only when the gate fails.
   */
  readonly page: DispatchedPage;
  /** Revision ID of the current revision (undefined for delete events). */
  readonly revisionId?: string;
  /**
   * Namespaces the page belonged to BEFORE the ACL change.
   * Required when type === 'acl-change'; ignored otherwise.
   */
  readonly previousNamespaces?: ReadonlyArray<Namespace>;
}

/**
 * Represents a bulk operation affecting many descendant pages at once.
 *
 * `type`:
 *   - 'rename-prefix' — parent page path renamed; all descendants shift prefix
 */
export type BulkPageOperationEventType = 'rename-prefix';

export interface BulkPageOperationEvent {
  readonly type: BulkPageOperationEventType;
  /** Namespaces affected by the operation. */
  readonly namespaces: ReadonlyArray<Namespace>;
  /** The old path prefix. */
  readonly oldPrefix?: string;
  /** The new path prefix. */
  readonly newPrefix?: string;
}

// ---------------------------------------------------------------------------
// VaultDispatcher interface
// ---------------------------------------------------------------------------

/**
 * Represents the rename of a single page (the page itself, not its descendants).
 *
 * A GROWI page is stored in the namespace tree as a blob (`<name>.md`), so a
 * rename of the page's own path cannot be expressed as a directory-subtree
 * `rename-prefix` (that op only relocates `type === 'tree'` entries). We model
 * a single-page rename as remove(oldPath) + upsert(newPath) instead, which
 * correctly moves the blob. On the v5 page tree, descendants are relocated by
 * the `rename-prefix` instruction emitted from the 'updateMany' event.
 */
export interface PageRenamedEvent {
  /** The page object reflecting the current (post-rename) state. */
  readonly page: DispatchedPage;
  /** The page path before the rename. */
  readonly oldPath: string;
  /** The page path after the rename. */
  readonly newPath: string;
}

/** Pages already renamed in the DB, each with its path after the rename. */
export interface PagesRelocatedEvent {
  readonly pages: ReadonlyArray<{
    readonly page: DispatchedPage;
    readonly pagePath: string;
  }>;
}

export interface VaultDispatcher {
  /**
   * Handle a single-page lifecycle event.
   * Writes upsert / remove instructions to vault_instructions.
   * For high-frequency upserts on the same namespace within a coalesce window,
   * individual writes are batched into a single bulk-upsert instruction.
   */
  onPageChanged(event: PageChangedEvent): Promise<void>;

  /**
   * Handle the rename of a single page's own path.
   * Emits a remove (old path) + upsert (new path) so the page's blob is
   * relocated within the namespace tree. The upsert writes the page's
   * revision when it is written, to the namespaces the page belongs to then;
   * the remove also covers those the event's page belonged to, in case its
   * grant changed since it was read.
   */
  onPageRenamed(event: PageRenamedEvent): Promise<void>;

  /**
   * Writes the current content of renamed pages at their new paths, in the
   * namespaces they belong to when it is written, as part of the rename
   * itself (not held by the rename gate).
   */
  onPagesRelocated(event: PagesRelocatedEvent): Promise<void>;

  /**
   * Handle a bulk operation affecting many descendant pages.
   * Writes rename-prefix instructions to vault_instructions,
   * one per affected namespace (regardless of descendant page count).
   *
   * @returns the namespaces whose instruction could not be written
   */
  onBulkOperation(
    event: BulkPageOperationEvent,
  ): Promise<ReadonlyArray<Namespace>>;
}

// ---------------------------------------------------------------------------
// Current page states
// ---------------------------------------------------------------------------

/** What a rename write reads from a page when it writes the page. */
export type CurrentPageState = PageGrantState & {
  /** Undefined when the page has no revision. */
  readonly revisionId?: string;
};

/** Reads the grant and revision of the pages that still exist, keyed by page id. */
export type ReadCurrentPageStates = (
  pageIds: ReadonlyArray<string>,
) => Promise<ReadonlyMap<string, CurrentPageState>>;

export const readCurrentPageStates: ReadCurrentPageStates = async (pageIds) => {
  const validIds = pageIds.filter((id) => isValidObjectId(id));
  if (validIds.length === 0) {
    return new Map();
  }
  const pages = await mongoose
    .model<PageDocument, PageModel>('Page')
    .find(
      { _id: { $in: validIds } },
      { grant: 1, grantedGroups: 1, grantedUsers: 1, revision: 1 },
    )
    .lean();
  return new Map(
    pages.map(({ _id, grant, grantedGroups, grantedUsers, revision }) => [
      _id.toString(),
      {
        grant,
        grantedGroups,
        grantedUsers,
        revisionId: resolveRevisionId(revision),
      },
    ]),
  );
};

// ---------------------------------------------------------------------------
// Coalesce buffer types (module-internal)
// ---------------------------------------------------------------------------

interface BulkUpsertEntry {
  pageId: string;
  pagePath: string;
  revisionId: string;
}

interface CoalesceBuffer {
  entries: BulkUpsertEntry[];
  timer: ReturnType<typeof setTimeout>;
}

// ---------------------------------------------------------------------------
// Write helpers
// ---------------------------------------------------------------------------

/**
 * Attempt a vault_instructions write and retry once on transient failure.
 * Decoupled from page-edit response: failures are logged as WARN and retried
 * asynchronously rather than surfaced to the caller.
 *
 * @returns whether the write succeeded
 */
const writeWithRetry = async (
  writeFn: () => Promise<void>,
  description: string,
): Promise<boolean> => {
  try {
    await writeFn();
    return true;
  } catch (firstError) {
    logger.warn(
      { error: firstError },
      `vault-dispatcher: write failed (${description}), retrying…`,
    );
    try {
      await writeFn();
      return true;
    } catch (secondError) {
      logger.warn(
        { error: secondError },
        `vault-dispatcher: write failed after retry (${description})`,
      );
      return false;
    }
  }
};

const writeInstruction = (
  op: VaultInstructionOp,
  payload: VaultInstructionPayload,
  description: string,
): Promise<boolean> =>
  writeWithRetry(
    () =>
      VaultInstruction.create({ op, payload, issuedAt: new Date() }).then(
        () => undefined,
      ),
    description,
  );

/**
 * Flush all accumulated entries for a namespace as one or more bulk-upsert
 * instructions (chunked at CHUNK_SIZE).
 * Chunks are written in parallel since ordering within a flush is not required.
 */
const flushCoalesceBuffer = async (
  namespace: Namespace,
  entries: BulkUpsertEntry[],
): Promise<void> => {
  // Partition entries into chunks of at most CHUNK_SIZE.
  const chunks: BulkUpsertEntry[][] = [];
  for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
    chunks.push(entries.slice(i, i + CHUNK_SIZE));
  }

  // Write all chunks concurrently — order within a flush does not matter.
  await Promise.all(
    chunks.map((chunk) =>
      writeInstruction(
        'bulk-upsert',
        {
          namespace,
          entries: chunk.map((e) => ({
            pageId: e.pageId,
            pagePath: e.pagePath,
            revisionId: e.revisionId,
          })),
        },
        `bulk-upsert namespace=${namespace} entries=${chunk.length}`,
      ),
    ),
  );
};

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a VaultDispatcher bound to the given VaultNamespaceMapper.
 *
 * The mapper, the rename gate and the page state reader are injected so that unit
 * tests can supply lightweight stubs without requiring MongoDB or the real
 * ACL resolution stack.
 */
export const createVaultDispatcher = (
  namespaceMapper: VaultNamespaceMapper,
  gate: RenameGate = createRenameGate(),
  readPageStates: ReadCurrentPageStates = readCurrentPageStates,
): VaultDispatcher => {
  /**
   * Per-namespace coalesce state.
   * Key: namespace string.
   * Value: pending entries + the timeout that will flush them.
   *
   * Invariant: if an entry exists in this map, its timer is pending.
   * When the timer fires OR when the entry count crosses CHUNK_SIZE
   * (triggering an immediate flush), the map entry is deleted.
   */
  const coalesceMap = new Map<Namespace, CoalesceBuffer>();

  /**
   * Enqueue one upsert entry into the coalesce buffer for the given namespace.
   * If the buffer reaches CHUNK_SIZE, the chunk is flushed immediately without
   * waiting for the timer (avoids unbounded memory accumulation).
   *
   * All flushes are fire-and-forget from the caller's perspective — errors are
   * caught internally and logged as WARN.
   */
  const enqueueUpsert = (
    namespace: Namespace,
    entry: BulkUpsertEntry,
  ): void => {
    let buf = coalesceMap.get(namespace);

    if (buf == null) {
      // Start a new coalesce window for this namespace.
      const timer = setTimeout(() => {
        const currentBuf = coalesceMap.get(namespace);
        coalesceMap.delete(namespace);
        if (currentBuf == null || currentBuf.entries.length === 0) {
          return;
        }

        if (currentBuf.entries.length >= COALESCE_THRESHOLD) {
          // Enough events accumulated — flush as bulk-upsert.
          flushCoalesceBuffer(namespace, currentBuf.entries).catch((err) => {
            logger.warn(
              { namespace, error: err },
              'vault-dispatcher: failed to flush coalesce buffer',
            );
          });
        } else {
          // Below threshold — write individual upsert instructions concurrently.
          Promise.all(
            currentBuf.entries.map((e) =>
              writeInstruction(
                'upsert',
                {
                  namespace,
                  pageId: e.pageId,
                  pagePath: e.pagePath,
                  revisionId: e.revisionId,
                },
                `upsert namespace=${namespace} pageId=${e.pageId}`,
              ),
            ),
          ).catch((err) => {
            logger.warn(
              { namespace, error: err },
              'vault-dispatcher: failed to write upserts on timer flush',
            );
          });
        }
      }, COALESCE_WINDOW_MS);

      buf = { entries: [], timer };
      coalesceMap.set(namespace, buf);
    }

    buf.entries.push(entry);

    // If entries hit CHUNK_SIZE, flush this chunk immediately.
    if (buf.entries.length >= CHUNK_SIZE) {
      clearTimeout(buf.timer);
      coalesceMap.delete(namespace);
      const entriesToFlush = buf.entries;
      flushCoalesceBuffer(namespace, entriesToFlush).catch((err) => {
        logger.warn(
          { namespace, error: err },
          'vault-dispatcher: failed to flush full chunk',
        );
      });
    }
  };

  /**
   * Drop the page's upserts still waiting in the coalesce window. Instructions
   * written right away (remove, acl-change, rename) would otherwise be
   * overtaken by the buffered upsert when its timer fires.
   */
  const dropPendingUpserts = (
    namespaces: ReadonlyArray<Namespace>,
    pageId: string,
  ): void => {
    for (const ns of namespaces) {
      const buf = coalesceMap.get(ns);
      if (buf != null) {
        buf.entries = buf.entries.filter((entry) => entry.pageId !== pageId);
      }
    }
  };

  /**
   * Point the upserts still waiting in the coalesce window at the new prefix.
   * They are written after the rename-prefix, when the directory has already
   * moved, and would otherwise recreate the file at the old path.
   */
  const retargetPendingUpserts = (
    namespaces: ReadonlyArray<Namespace>,
    oldPrefix: string,
    newPrefix: string,
  ): void => {
    for (const ns of namespaces) {
      const buf = coalesceMap.get(ns);
      if (buf != null) {
        buf.entries = buf.entries.map((entry) =>
          entry.pagePath.startsWith(`${oldPrefix}/`)
            ? {
                ...entry,
                pagePath: `${newPrefix}${entry.pagePath.slice(oldPrefix.length)}`,
              }
            : entry,
        );
      }
    }
  };

  // Per-page event order: see growi-vault-gateway design.md (VaultDispatcher).
  const pageTails = new Map<string, Promise<void>>();

  /**
   * Runs the task once every earlier task for any of the pages has settled,
   * and makes later tasks for those pages wait for it. The tails are taken
   * and replaced synchronously, so a task only waits on tasks queued before
   * it and no two tasks can wait on each other.
   */
  const runInPagesOrder = (
    pageIds: ReadonlyArray<string>,
    task: () => Promise<void>,
  ): Promise<void> => {
    const ids = [...new Set(pageIds)];
    const run = Promise.all(ids.map((id) => pageTails.get(id))).then(task);
    const tail = run.catch(() => undefined);
    for (const id of ids) {
      pageTails.set(id, tail);
    }
    tail.then(() => {
      for (const id of ids) {
        if (pageTails.get(id) === tail) {
          pageTails.delete(id);
        }
      }
    });
    return run;
  };

  /**
   * Reads the pages' grants and revisions now. When the read fails twice, the
   * pages are treated as gone, so no upsert goes to a namespace they may have
   * left.
   */
  const readStatesNow = async (
    pageIds: ReadonlyArray<string>,
  ): Promise<ReadonlyMap<string, CurrentPageState>> => {
    try {
      return await readPageStates(pageIds);
    } catch (firstError) {
      logger.warn(
        { error: firstError },
        'vault-dispatcher: failed to read the current pages, retrying…',
      );
      try {
        return await readPageStates(pageIds);
      } catch (secondError) {
        logger.warn(
          { error: secondError, pageIds },
          'vault-dispatcher: failed to read the current pages, writing no upsert for these pages',
        );
        return new Map();
      }
    }
  };

  const currentNamespacesOf = (
    state: CurrentPageState | undefined,
  ): ReadonlyArray<Namespace> =>
    state == null ? [] : namespaceMapper.computePageNamespaces(state).current;

  // Gate answers not yet turned into instructions; a folder move waits for
  // them (see growi-vault-gateway design.md, VaultDispatcher).
  const inFlight = new Set<Promise<void>>();

  const trackInFlight = async (work: () => Promise<void>): Promise<void> => {
    const running = work();
    inFlight.add(running);
    try {
      await running;
    } finally {
      inFlight.delete(running);
    }
  };

  /** Falls back to the event's path and grant, so a gate failure never stops a write. */
  const admitOrFallBack = async (page: DispatchedPage): Promise<Admission> => {
    const pageId = page._id.toString();
    try {
      return await gate.admit(pageId);
    } catch (error) {
      logger.warn(
        { error, pageId },
        'vault-dispatcher: rename gate failed, writing at the event path by the event grant',
      );
      const { path, grant, grantedGroups, grantedUsers } = page;
      return {
        kind: 'write',
        pagePath: path,
        grantState: { grant, grantedGroups, grantedUsers },
      };
    }
  };

  /** Reads no renames when the gate fails, so the removes are still written. */
  const renamesInProgressOrNone = async (
    pageId: string,
  ): Promise<ReadonlyArray<RenameRange>> => {
    try {
      return await gate.renamesInProgress();
    } catch (error) {
      logger.warn(
        { error, pageId },
        'vault-dispatcher: rename gate failed to read the renames, removing at the page paths only',
      );
      return [];
    }
  };

  /** The namespaces the page belongs to by the grant the gate read; none when it is gone. */
  const admittedNamespacesOf = (
    admission: Admission,
  ): ReadonlyArray<Namespace> =>
    admission.kind === 'gone'
      ? []
      : namespaceMapper.computePageNamespaces(admission.grantState).current;

  /** Enqueues the upserts of a written admission; writes nothing otherwise. */
  const enqueueAdmitted = (
    pageId: string,
    admission: Admission,
    revisionId: string,
  ): void => {
    if (admission.kind !== 'write') {
      return;
    }
    for (const ns of admittedNamespacesOf(admission)) {
      enqueueUpsert(ns, { pageId, pagePath: admission.pagePath, revisionId });
    }
  };

  /** Upserts the page at the admitted path; writes nothing when not admitted. */
  const upsertAdmitted = async (
    page: DispatchedPage,
    revisionId: string,
  ): Promise<void> => {
    const pageId = page._id.toString();
    // Skip pages that have no revision yet (e.g. auto-generated intermediate
    // path pages). vault-manager would fail with a MongoDB ObjectId cast error
    // if we forwarded an empty revisionId.
    if (!revisionId) {
      logger.debug(
        { pageId, pagePath: page.path },
        'vault-dispatcher: skipping upsert for page without revision',
      );
      return;
    }
    await trackInFlight(async () => {
      enqueueAdmitted(pageId, await admitOrFallBack(page), revisionId);
    });
  };

  const handlePageChanged = async (event: PageChangedEvent): Promise<void> => {
    const { type, page } = event;
    const pageId = page._id.toString();
    const pagePath = page.path;
    const revisionId = event.revisionId ?? '';

    if (type === 'create' || type === 'update') {
      await upsertAdmitted(page, revisionId);
      return;
    }

    if (type === 'delete') {
      // Remove from the namespaces of the grant the deletion read, and of the
      // grant stored now (a trashed page stays in the DB): a grant changed
      // after the deletion read the page is only in the latter.
      // Concurrent writes are safe here — remove instructions are independent.
      const eventNamespaces =
        namespaceMapper.computePageNamespaces(page).current;
      dropPendingUpserts(eventNamespaces, pageId);
      await trackInFlight(async () => {
        const storedNamespaces = currentNamespacesOf(
          (await readStatesNow([pageId])).get(pageId),
        );
        dropPendingUpserts(storedNamespaces, pageId);
        const namespaces = [
          ...new Set([...eventNamespaces, ...storedNamespaces]),
        ];
        // A system deletion is not stopped by a rename, so the page may sit
        // on either side of one (see growi-vault-gateway design.md, VaultDispatcher).
        const removePaths = pathsAcrossRenames(
          pagePath,
          await renamesInProgressOrNone(pageId),
        );
        await Promise.all(
          namespaces.flatMap((ns) =>
            removePaths.map((removePath) =>
              writeInstruction(
                'remove',
                { namespace: ns, pageId, pagePath: removePath },
                `remove namespace=${ns} pageId=${pageId}`,
              ),
            ),
          ),
        );
      });
      return;
    }

    if (type === 'acl-change') {
      await trackInFlight(async () => {
        // Read before admitting: a rename that moves the page and finishes in
        // between is still known, and one starting later holds the page.
        const renamesBeforeAdmit = await renamesInProgressOrNone(pageId);
        const admission = await admitOrFallBack(page);
        // The event's grant may be older than a grant change already
        // handled for the page (growi-vault-gateway Req 4.29). A namespace
        // the page stays in gets no remove: removes and upserts are written
        // concurrently, so their order is not guaranteed.
        const current = admittedNamespacesOf(admission);
        const leftNamespaces = (event.previousNamespaces ?? []).filter(
          (ns) => !current.includes(ns),
        );

        if (leftNamespaces.length === 0) {
          if (revisionId) {
            enqueueAdmitted(pageId, admission, revisionId);
          }
          return;
        }

        dropPendingUpserts([...leftNamespaces, ...current], pageId);

        // The file may still be where the page was when its grant changed, or
        // already where it is now, on either side of a rename, running or
        // stopped (growi-vault-gateway Req 4.20).
        const renames = [
          ...(admission.kind === 'held' ? admission.renames : []),
          ...renamesBeforeAdmit,
        ];
        const removePaths = [
          ...new Set([
            ...pathsAcrossRenames(pagePath, renames),
            ...(admission.kind === 'gone'
              ? []
              : pathsAcrossRenames(admission.pagePath, renames)),
          ]),
        ];
        const removes = leftNamespaces.flatMap((ns) =>
          removePaths.map((removePath) =>
            writeInstruction(
              'remove',
              { namespace: ns, pageId, pagePath: removePath },
              `acl-remove namespace=${ns} pageId=${pageId}`,
            ),
          ),
        );

        // A page without a revision (e.g. an auto-generated intermediate
        // path) cannot be upserted: vault-manager rejects an empty revisionId.
        const upsertPath =
          admission.kind === 'write' && revisionId ? admission.pagePath : null;
        const upserts =
          upsertPath != null
            ? current.map((ns) =>
                writeInstruction(
                  'upsert',
                  {
                    namespace: ns,
                    pageId,
                    pagePath: upsertPath,
                    revisionId,
                  },
                  `acl-upsert namespace=${ns} pageId=${pageId}`,
                ),
              )
            : [];

        await Promise.all([...removes, ...upserts]);
      });
      return;
    }

    logger.warn(
      { type },
      'vault-dispatcher: received unknown PageChangedEvent type',
    );
  };

  const handlePageRenamed = async (event: PageRenamedEvent): Promise<void> => {
    const { page, oldPath, newPath } = event;
    const pageId = page._id.toString();

    // The event's page can predate a grant change already handled for it,
    // which removed the page only at the path it had in the DB then (the new
    // one), so the old-path file can sit in a namespace the page has left.
    const { current: namespacesWhenRead } =
      namespaceMapper.computePageNamespaces(page);
    const state = (await readStatesNow([pageId])).get(pageId);
    const current = currentNamespacesOf(state);
    const revisionId = state?.revisionId;
    const removeFrom = [...new Set([...namespacesWhenRead, ...current])];
    dropPendingUpserts(removeFrom, pageId);

    const removes = removeFrom.map((ns) =>
      writeInstruction(
        'remove',
        { namespace: ns, pageId, pagePath: oldPath },
        `rename-remove namespace=${ns} pageId=${pageId}`,
      ),
    );

    // Skip the upsert when no revision is available (e.g. auto-generated
    // intermediate pages); vault-manager would fail on an empty revisionId.
    // The old-path removal still runs so no orphan blob is left behind.
    const upserts = revisionId
      ? current.map((ns) =>
          writeInstruction(
            'upsert',
            {
              namespace: ns,
              pageId,
              pagePath: newPath,
              revisionId,
            },
            `rename-upsert namespace=${ns} pageId=${pageId}`,
          ),
        )
      : [];

    await Promise.all([...removes, ...upserts]);
  };

  const handlePagesRelocated = async (
    event: PagesRelocatedEvent,
  ): Promise<void> => {
    const states = await readStatesNow(
      event.pages.map(({ page }) => page._id.toString()),
    );
    const entriesByNamespace = new Map<Namespace, BulkUpsertEntry[]>();
    for (const { page, pagePath } of event.pages) {
      const pageId = page._id.toString();
      const { current: namespacesWhenRead } =
        namespaceMapper.computePageNamespaces(page);
      const state = states.get(pageId);
      const current = currentNamespacesOf(state);
      dropPendingUpserts([...namespacesWhenRead, ...current], pageId);
      const revisionId = state?.revisionId;
      if (revisionId == null) {
        continue;
      }
      for (const ns of current) {
        const entries = entriesByNamespace.get(ns) ?? [];
        entries.push({ pageId, pagePath, revisionId });
        entriesByNamespace.set(ns, entries);
      }
    }

    await Promise.all(
      [...entriesByNamespace].map(([ns, entries]) =>
        flushCoalesceBuffer(ns, entries),
      ),
    );
  };

  return {
    onPageChanged(event: PageChangedEvent): Promise<void> {
      return runInPagesOrder([event.page._id.toString()], () =>
        handlePageChanged(event),
      );
    },

    onPageRenamed(event: PageRenamedEvent): Promise<void> {
      return runInPagesOrder([event.page._id.toString()], () =>
        handlePageRenamed(event),
      );
    },

    onPagesRelocated(event: PagesRelocatedEvent): Promise<void> {
      return runInPagesOrder(
        event.pages.map(({ page }) => page._id.toString()),
        () => handlePagesRelocated(event),
      );
    },

    async onBulkOperation(
      event: BulkPageOperationEvent,
    ): Promise<ReadonlyArray<Namespace>> {
      // Admissions that start later meet the running rename and are held.
      await Promise.allSettled([...inFlight]);
      if (event.oldPrefix != null && event.newPrefix != null) {
        retargetPendingUpserts(
          event.namespaces,
          event.oldPrefix,
          event.newPrefix,
        );
      }
      // One rename-prefix instruction per affected namespace, written concurrently.
      const written = await Promise.all(
        event.namespaces.map((ns) =>
          writeInstruction(
            'rename-prefix',
            {
              namespace: ns,
              oldPrefix: event.oldPrefix,
              newPrefix: event.newPrefix,
            },
            `rename-prefix namespace=${ns}`,
          ),
        ),
      );
      return event.namespaces.filter((_ns, i) => !written[i]);
    },
  };
};

// ---------------------------------------------------------------------------
// Default singleton
// ---------------------------------------------------------------------------

// The default singleton is created lazily (imported where needed) so that
// the production consumer can inject the real vaultNamespaceMapper while
// tests inject a stub.
// Export the factory and let the feature-registration module wire the singleton.

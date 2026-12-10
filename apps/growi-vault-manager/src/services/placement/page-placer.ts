import { VAULT_PLACEMENT_BATCH_SIZE } from '@growi/core/dist/interfaces/vault';

import { PageModel } from '../../models/page.js';
import {
  type PlacementNarrowing,
  type PlacementWidening,
  VaultPagePlacementModel,
} from '../../models/vault-page-placement.js';
import {
  applyNamespaceChanges,
  NamespaceStateNotRecordedError,
} from '../vault-namespace-builder.js';
import { withNamespaceLock } from '../vault-namespace-lock.js';
import { planFromDb } from './placement-loader.js';
import type {
  FileChange,
  PageRecord,
  PlacementRecord,
  PlacementTarget,
  PlanInput,
} from './types.js';

export interface PlacePagesResult {
  /** The distinct pages asked for, whether or not anything changed for them. */
  readonly placedPageCount: number;
  /** The namespaces the plan changed files in, sorted. */
  readonly touchedNamespaces: readonly string[];
}

/** Callers split larger work; a larger call is a caller's bug, not a page's. */
function assertWithinBatchSize(pageCount: number): void {
  if (pageCount > VAULT_PLACEMENT_BATCH_SIZE) {
    throw new Error(
      `cannot place ${pageCount} pages in one call; the limit is ${VAULT_PLACEMENT_BATCH_SIZE}`,
    );
  }
}

const targetKey = ({ namespace, filePath }: PlacementTarget): string =>
  `${namespace}\0${filePath}`;

const sameTargets = (
  a: readonly PlacementTarget[],
  b: readonly PlacementTarget[],
): boolean => {
  const keys = new Set(a.map(targetKey));
  return (
    keys.size === new Set(b.map(targetKey)).size &&
    b.every((target) => keys.has(targetKey(target)))
  );
};

const isSettled = (
  record: PlacementRecord | undefined,
  narrowing: PlacementNarrowing,
): boolean =>
  record == null
    ? narrowing.targets.length === 0
    : record.pagePath === narrowing.pagePath &&
      record.revisionId === narrowing.revisionId &&
      record.blobOid != null &&
      record.blobOid === narrowing.blobOid &&
      sameTargets(record.targets, narrowing.targets);

/**
 * The record each page gets once its files are written, for the pages whose record differs
 * from it; a page already placed as its record says is left alone (req 6.6).
 */
function narrowingsOf(
  input: PlanInput,
  placedTargets: ReadonlyMap<string, readonly PlacementTarget[]>,
): Map<string, PlacementNarrowing> {
  const narrowings = new Map<string, PlacementNarrowing>();
  for (const [pageId, desired] of input.desired) {
    const record = input.records.get(pageId);
    const narrowing: PlacementNarrowing =
      desired.kind === 'placed'
        ? {
            pagePath: desired.pagePath,
            revisionId: desired.revisionId,
            blobOid: desired.blobOid,
            targets: placedTargets.get(pageId) ?? [],
          }
        : {
            pagePath: record?.pagePath ?? '',
            revisionId: null,
            blobOid: null,
            targets: [],
          };
    if (!isSettled(record, narrowing)) {
      narrowings.set(pageId, narrowing);
    }
  }
  return narrowings;
}

/**
 * Commits each namespace's changes under the lock of the namespaces written. Every
 * namespace whose ref moved has its state recorded before this returns or throws: a rerun
 * of the placement finds no tree change there, makes no commit and would leave the state,
 * which keys the view cache, stale.
 *
 * @throws NamespaceStateNotRecordedError naming every namespace still unrecorded, when
 *   recording fails again after the lock is released; otherwise the first other failure.
 */
async function writeChanges(
  changes: ReadonlyMap<string, readonly FileChange[]>,
  pageCount: number,
): Promise<void> {
  const unrecorded: NamespaceStateNotRecordedError[] = [];
  try {
    await withNamespaceLock([...changes.keys()], async () => {
      for (const [namespace, changesHere] of changes) {
        try {
          // biome-ignore lint/performance/noAwaitInLoops: namespaces are written one by one under one lock
          await applyNamespaceChanges(
            namespace,
            changesHere,
            `vault: ${namespace} place ${pageCount} pages\n\n` +
              `operation: place-pages\n` +
              `changeCount: ${changesHere.length}`,
          );
        } catch (error) {
          // The ref has moved; the other namespaces are still written.
          if (!(error instanceof NamespaceStateNotRecordedError)) {
            throw error;
          }
          unrecorded.push(error);
        }
      }
    });
  } finally {
    // After the lock is released: completeRecording takes it, and it is not reentrant.
    await completeRecordings(unrecorded);
  }
}

async function completeRecordings(
  unrecorded: readonly NamespaceStateNotRecordedError[],
): Promise<void> {
  const stillUnrecorded: string[] = [];
  let lastFailure: unknown;
  for (const error of unrecorded) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: each failure names its own namespace
      await error.completeRecording();
    } catch (failure) {
      stillUnrecorded.push(...error.namespaces);
      lastFailure = failure;
    }
  }
  if (stillUnrecorded.length > 0) {
    throw new NamespaceStateNotRecordedError(stillUnrecorded, lastFailure);
  }
}

/**
 * Places pages already read from the DB, with their placement records: every file of a
 * page ends up only at the targets its record in `pages` resolves to (none for null),
 * and the placement list says so. Pages whose file stands at a folder a placed target
 * needs are placed again in the same call (research.md P21).
 *
 * @throws on git, disk and DB failures, to be retried; never for a reason on the page's side.
 */
export async function placeLoadedPages(
  pages: ReadonlyMap<string, PageRecord | null>,
  records: ReadonlyMap<string, PlacementRecord>,
): Promise<PlacePagesResult> {
  assertWithinBatchSize(pages.size);
  const { input, plan } = await planFromDb(pages, records);
  const { changes, placedTargets } = plan;
  const narrowings = narrowingsOf(input, placedTargets);

  if (changes.size > 0) {
    // Widen before git, narrow after it, so the list holds every target a file may be at (req 2.8).
    const widenings = new Map<string, PlacementWidening>(
      [...narrowings].map(([pageId, { pagePath, targets }]) => [
        pageId,
        { pagePath, targets },
      ]),
    );
    await VaultPagePlacementModel.widen(widenings);
    await writeChanges(changes, pages.size);
  }
  if (narrowings.size > 0) {
    await VaultPagePlacementModel.narrow(narrowings);
  }

  return {
    placedPageCount: pages.size,
    touchedNamespaces: [...changes.keys()].sort(),
  };
}

/** Places the given pages as the DB records them now (read from the primary). */
export async function placePages(
  pageIds: readonly string[],
): Promise<PlacePagesResult> {
  const ids = [...new Set(pageIds)];
  assertWithinBatchSize(ids.length);
  const [found, records] = await Promise.all([
    PageModel.findRecordsByIds(ids),
    VaultPagePlacementModel.findByPageIds(ids),
  ]);
  const foundById = new Map(found.map((page) => [page._id, page]));
  return placeLoadedPages(
    new Map(ids.map((id) => [id, foundById.get(id) ?? null])),
    records,
  );
}

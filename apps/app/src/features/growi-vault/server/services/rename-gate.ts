import type { FilterQuery } from 'mongoose';
import mongoose from 'mongoose';

import { PageActionStage, PageActionType } from '~/interfaces/page-operation';
import type { PageDocument, PageModel } from '~/server/models/page';
import PageOperation, {
  type PageOperationDocument,
} from '~/server/models/page-operation';

export interface RenameRange {
  readonly fromPath: string;
  readonly toPath: string;
}

/** Ancestors of the path, nearest last, excluding the root: '/a/b/c' -> ['/a', '/a/b']. */
export const ancestorPathsOf = (pagePath: string): string[] => {
  const segments = pagePath.split('/').filter((segment) => segment !== '');
  return segments
    .slice(0, -1)
    .map((_, i) => `/${segments.slice(0, i + 1).join('/')}`);
};

const isUnderPath = (pagePath: string, rootPath: string): boolean =>
  pagePath.startsWith(`${rootPath}/`);

/** True when the page is strictly under the rename's old path or new path. */
export const isUnderRenameRange = (
  pagePath: string,
  rename: RenameRange,
): boolean =>
  isUnderPath(pagePath, rename.fromPath) ||
  isUnderPath(pagePath, rename.toPath);

/**
 * The path plus what it reads as on the other side of each rename it is under:
 * '/a/x' under '/a' -> '/b' gives ['/a/x', '/b/x']. When a path is under both
 * sides (e.g. '/a' -> '/a/b'), the forward and the backward reading are both
 * returned because the page may currently sit at either.
 */
export const pathsAcrossRenames = (
  pagePath: string,
  renames: ReadonlyArray<RenameRange>,
): string[] => {
  const candidates = new Set<string>([pagePath]);
  for (const { fromPath, toPath } of renames) {
    if (isUnderPath(pagePath, fromPath)) {
      candidates.add(`${toPath}${pagePath.slice(fromPath.length)}`);
    }
    if (isUnderPath(pagePath, toPath)) {
      candidates.add(`${fromPath}${pagePath.slice(toPath.length)}`);
    }
  }
  return [...candidates];
};

/** A rename whose expiry passed longer ago than this is treated as stopped. */
export const RENAME_STUCK_GRACE_MS = 10 * 60 * 1000;

export type Admission =
  /** Not in any running rename's range: write at this path read from the DB. */
  | { readonly kind: 'write'; readonly pagePath: string }
  /** The page is gone from the DB: write nothing. */
  | { readonly kind: 'gone' }
  /** Held by these running renames; recorded on them. `pagePath` is the path the decision used (the caller-read one for `admitMany`), so it may be stale: writers re-read held pages when the rename ends. */
  | {
      readonly kind: 'held';
      readonly pagePath: string;
      readonly renames: ReadonlyArray<RenameRange>;
    };

/** A page as the caller read it from the DB. */
export interface AdmissionCandidate {
  readonly id: string;
  readonly path: string;
}

/** Pages held by stopped renames, and the renames they were read from. */
export interface TakenOverChanges {
  readonly pageIds: ReadonlyArray<string>;
  readonly renameIds: ReadonlyArray<string>;
}

export interface RenameGate {
  /** Reads the page's current path and either admits it or holds it. */
  admit(pageId: string): Promise<Admission>;
  /** Admits pages read from the DB in one batch (drift sweep, reconcile). */
  admitMany(
    pages: ReadonlyArray<AdmissionCandidate>,
  ): Promise<ReadonlyMap<string, Admission>>;
  /** Returns the held page ids of the renames that stopped, leaving them recorded. */
  takeOverStuckChanges(): Promise<TakenOverChanges>;
  /** Removes the given pages from the given renames, while still stopped, once they were written. */
  releaseTakenOver(released: TakenOverChanges): Promise<void>;
}

const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;

/** Resolves to null when no page has this id. */
const readPagePath = async (pageId: string): Promise<string | null> => {
  if (!OBJECT_ID_PATTERN.test(pageId)) {
    return null;
  }
  const page = await mongoose
    .model<PageDocument, PageModel>('Page')
    .findById(pageId, { path: 1 })
    .lean();
  return page?.path ?? null;
};

const stuckThreshold = (): Date => new Date(Date.now() - RENAME_STUCK_GRACE_MS);

const runningRenameFilter = (): FilterQuery<PageOperationDocument> => ({
  actionType: PageActionType.Rename,
  actionStage: PageActionStage.Sub,
  unprocessableExpiryDate: { $gt: stuckThreshold() },
});

const stoppedRenameFilter = (): FilterQuery<PageOperationDocument> => ({
  actionType: PageActionType.Rename,
  actionStage: PageActionStage.Sub,
  unprocessableExpiryDate: { $lte: stuckThreshold() },
});

/** Holds the page on the running renames over this path, or admits it at this path. */
const decide = async (
  pageId: string,
  pagePath: string,
): Promise<Exclude<Admission, { kind: 'gone' }>> => {
  const ancestors = ancestorPathsOf(pagePath);
  if (ancestors.length === 0) {
    return { kind: 'write', pagePath };
  }

  const running = runningRenameFilter();
  const candidates = await PageOperation.find(
    {
      ...running,
      $or: [{ fromPath: { $in: ancestors } }, { toPath: { $in: ancestors } }],
    },
    { fromPath: 1, toPath: 1 },
  ).lean();

  const pageObjectId = new mongoose.Types.ObjectId(pageId);
  // Re-checking the running condition in the update closes the gap with a
  // rename that finished after the find. matchedCount, not modifiedCount,
  // tells whether it holds the page: $addToSet of an id already recorded
  // matches without modifying.
  const heldBy = await Promise.all(
    candidates.map(async ({ _id, fromPath, toPath }) => {
      if (toPath == null) {
        return null;
      }
      const { matchedCount } = await PageOperation.updateOne(
        { _id, ...running },
        { $addToSet: { changedPageIds: pageObjectId } },
      );
      return matchedCount > 0 ? { fromPath, toPath } : null;
    }),
  );
  const renames = heldBy.filter(
    (rename): rename is RenameRange => rename != null,
  );

  return renames.length > 0
    ? { kind: 'held', pagePath, renames }
    : { kind: 'write', pagePath };
};

// Re-read after a non-held decision: see growi-vault-gateway design.md (RenameGate, admit).
const MAX_DECISIONS = 3;

const admit = async (pageId: string): Promise<Admission> => {
  let pagePath = await readPagePath(pageId);
  for (let decisions = 0; decisions < MAX_DECISIONS; decisions++) {
    if (pagePath == null) {
      return { kind: 'gone' };
    }
    // biome-ignore lint/performance/noAwaitInLoops: each decision depends on the path re-read after the previous one
    const admission = await decide(pageId, pagePath);
    if (admission.kind === 'held') {
      return admission;
    }
    const rereadPath = await readPagePath(pageId);
    if (rereadPath === pagePath) {
      return admission;
    }
    pagePath = rereadPath;
  }
  return pagePath == null ? { kind: 'gone' } : { kind: 'write', pagePath };
};

/** Records the ids on the rename while it still runs; true when it did. */
const recordOnRename = async (
  renameId: mongoose.Types.ObjectId,
  pageIds: ReadonlyArray<string>,
): Promise<boolean> => {
  const { matchedCount } = await PageOperation.updateOne(
    { _id: renameId, ...runningRenameFilter() },
    {
      $addToSet: {
        changedPageIds: {
          $each: pageIds.map((id) => new mongoose.Types.ObjectId(id)),
        },
      },
    },
  );
  return matchedCount > 0;
};

/** Holds the pages on the running renames over their paths, as one update per rename. */
const holdMany = async (
  pages: ReadonlyArray<AdmissionCandidate>,
): Promise<Map<string, RenameRange[]>> => {
  const running = await PageOperation.find(runningRenameFilter(), {
    fromPath: 1,
    toPath: 1,
  }).lean();

  const recorded = await Promise.all(
    running.map(async ({ _id, fromPath, toPath }) => {
      if (toPath == null) {
        return null;
      }
      const rename: RenameRange = { fromPath, toPath };
      const pageIds = pages
        .filter((page) => isUnderRenameRange(page.path, rename))
        .map((page) => page.id);
      if (pageIds.length === 0) {
        return null;
      }
      return (await recordOnRename(_id, pageIds)) ? { rename, pageIds } : null;
    }),
  );

  const heldBy = new Map<string, RenameRange[]>();
  for (const { rename, pageIds } of recorded.filter((entry) => entry != null)) {
    for (const pageId of pageIds) {
      heldBy.set(pageId, [...(heldBy.get(pageId) ?? []), rename]);
    }
  }
  return heldBy;
};

const readPagePaths = async (
  pageIds: ReadonlyArray<string>,
): Promise<Map<string, string>> => {
  const pages = await mongoose
    .model<PageDocument, PageModel>('Page')
    .find({ _id: { $in: pageIds } }, { path: 1 })
    .lean();
  return new Map(pages.map((page) => [page._id.toString(), page.path]));
};

const admitMany = async (
  pages: ReadonlyArray<AdmissionCandidate>,
): Promise<ReadonlyMap<string, Admission>> => {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const candidates = [...byId.values()].filter((page) =>
    OBJECT_ID_PATTERN.test(page.id),
  );
  if (candidates.length === 0) {
    return new Map([...byId.keys()].map((id) => [id, { kind: 'gone' }]));
  }

  const heldBy = await holdMany(candidates);

  // As in admit, a path the caller read before a rename finished moving the
  // page may be stale: re-read the pages not held, and re-decide the ones
  // that moved one by one (see growi-vault-gateway design.md, RenameGate).
  const notHeld = candidates.filter((page) => !heldBy.has(page.id));
  const currentPaths =
    notHeld.length > 0
      ? await readPagePaths(notHeld.map((page) => page.id))
      : new Map<string, string>();
  const moved = notHeld.filter((page) => {
    const currentPath = currentPaths.get(page.id);
    return currentPath != null && currentPath !== page.path;
  });
  const redecided = new Map(
    await Promise.all(
      moved.map(async (page) => [page.id, await admit(page.id)] as const),
    ),
  );

  const decideOne = (id: string, path: string): Admission => {
    const renames = heldBy.get(id);
    if (renames != null) {
      return { kind: 'held', pagePath: path, renames };
    }
    const redecision = redecided.get(id);
    if (redecision != null) {
      return redecision;
    }
    return currentPaths.has(id)
      ? { kind: 'write', pagePath: path }
      : { kind: 'gone' };
  };
  return new Map(
    [...byId.values()].map(({ id, path }) => [id, decideOne(id, path)]),
  );
};

const takeOverStuckChanges = async (): Promise<TakenOverChanges> => {
  const renames = await PageOperation.find(
    { ...stoppedRenameFilter(), 'changedPageIds.0': { $exists: true } },
    { changedPageIds: 1 },
  ).lean();
  const pageIds = new Set(
    renames.flatMap(({ changedPageIds }) =>
      (changedPageIds ?? []).map((id) => id.toString()),
    ),
  );
  return {
    pageIds: [...pageIds],
    renameIds: renames.map(({ _id }) => _id.toString()),
  };
};

const toObjectIds = (ids: ReadonlyArray<string>): mongoose.Types.ObjectId[] =>
  ids
    .filter((id) => OBJECT_ID_PATTERN.test(id))
    .map((id) => new mongoose.Types.ObjectId(id));

// Only the renames taken over, and only while still stopped: a rename that
// resumed since the take-over, or one that stopped after it, keeps its held
// pages (it may hold changes made after the pages were read).
const releaseTakenOver = async ({
  pageIds,
  renameIds,
}: TakenOverChanges): Promise<void> => {
  const pageObjectIds = toObjectIds(pageIds);
  const renameObjectIds = toObjectIds(renameIds);
  if (pageObjectIds.length === 0 || renameObjectIds.length === 0) {
    return;
  }
  await PageOperation.updateMany(
    {
      _id: { $in: renameObjectIds },
      ...stoppedRenameFilter(),
      changedPageIds: { $in: pageObjectIds },
    },
    { $pullAll: { changedPageIds: pageObjectIds } },
  );
};

export const createRenameGate = (): RenameGate => ({
  admit,
  admitMany,
  takeOverStuckChanges,
  releaseTakenOver,
});

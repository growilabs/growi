import { isValidObjectId } from '@growi/core/dist/utils/objectid-utils';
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
  /** Held by these running renames; recorded on them. `pagePath` may be stale (see growi-vault-gateway design.md, RenameGate admitMany). */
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
  /** The renames, running or stopped, whose range the path is in; records nothing. */
  renamesCovering(pagePath: string): Promise<ReadonlyArray<RenameRange>>;
  /** The running and stopped renames whose range contains the path, read without recording anything. */
  renamesOver(pagePath: string): Promise<ReadonlyArray<RenameRange>>;
}

const stuckThreshold = (): Date => new Date(Date.now() - RENAME_STUCK_GRACE_MS);

/** Renames moving descendants, whether running or stopped. */
const subRenameFilter: FilterQuery<PageOperationDocument> = {
  actionType: PageActionType.Rename,
  actionStage: PageActionStage.Sub,
};

const runningRenameFilter = (): FilterQuery<PageOperationDocument> => ({
  ...subRenameFilter,
  unprocessableExpiryDate: { $gt: stuckThreshold() },
});

const stoppedRenameFilter = (): FilterQuery<PageOperationDocument> => ({
  ...subRenameFilter,
  unprocessableExpiryDate: { $lte: stuckThreshold() },
});

const toObjectIds = (ids: ReadonlyArray<string>): mongoose.Types.ObjectId[] =>
  ids.map((id) => new mongoose.Types.ObjectId(id));

/**
 * Records the ids on the rename while it still runs; true when it did.
 * Re-checking the running condition in the update closes the gap with a
 * rename that finished after it was found. matchedCount, not modifiedCount,
 * tells whether it holds the pages: $addToSet of ids already recorded matches
 * without modifying.
 */
const recordOnRename = async (
  renameId: mongoose.Types.ObjectId,
  pageIds: ReadonlyArray<string>,
): Promise<boolean> => {
  const { matchedCount } = await PageOperation.updateOne(
    { _id: renameId, ...runningRenameFilter() },
    { $addToSet: { changedPageIds: { $each: toObjectIds(pageIds) } } },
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

/** Reads the current paths of the pages that exist; callers pass valid ids. */
const readPagePaths = async (
  pageIds: ReadonlyArray<string>,
): Promise<Map<string, string>> => {
  const pages = await mongoose
    .model<PageDocument, PageModel>('Page')
    .find({ _id: { $in: pageIds } }, { path: 1 })
    .lean();
  return new Map(pages.map((page) => [page._id.toString(), page.path]));
};

const readPagePath = async (pageId: string): Promise<string | null> =>
  isValidObjectId(pageId)
    ? ((await readPagePaths([pageId])).get(pageId) ?? null)
    : null;

// Re-read after a non-held decision: see growi-vault-gateway design.md (RenameGate, admit).
const MAX_DECISIONS = 3;

const admit = async (pageId: string): Promise<Admission> => {
  let pagePath = await readPagePath(pageId);
  for (let decisions = 0; decisions < MAX_DECISIONS; decisions++) {
    if (pagePath == null) {
      return { kind: 'gone' };
    }
    // biome-ignore lint/performance/noAwaitInLoops: each decision depends on the path re-read after the previous one
    const renames = (await holdMany([{ id: pageId, path: pagePath }])).get(
      pageId,
    );
    if (renames != null) {
      return { kind: 'held', pagePath, renames };
    }
    const rereadPath = await readPagePath(pageId);
    if (rereadPath === pagePath) {
      return { kind: 'write', pagePath };
    }
    pagePath = rereadPath;
  }
  return pagePath == null ? { kind: 'gone' } : { kind: 'write', pagePath };
};

const admitMany = async (
  pages: ReadonlyArray<AdmissionCandidate>,
): Promise<ReadonlyMap<string, Admission>> => {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const candidates = [...byId.values()].filter((page) =>
    isValidObjectId(page.id),
  );
  if (candidates.length === 0) {
    return new Map([...byId.keys()].map((id) => [id, { kind: 'gone' }]));
  }

  const heldBy = await holdMany(candidates);

  // As in admit, a path the caller read before a rename finished moving the
  // page may be stale (see growi-vault-gateway design.md, RenameGate).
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

// See growi-vault-gateway design.md (RenameGate, takeOverStuckChanges / releaseTakenOver).
const releaseTakenOver = async ({
  pageIds,
  renameIds,
}: TakenOverChanges): Promise<void> => {
  if (pageIds.length === 0 || renameIds.length === 0) {
    return;
  }
  const pageObjectIds = toObjectIds(pageIds);
  await PageOperation.updateMany(
    {
      _id: { $in: toObjectIds(renameIds) },
      ...stoppedRenameFilter(),
      changedPageIds: { $in: pageObjectIds },
    },
    { $pullAll: { changedPageIds: pageObjectIds } },
  );
};

const renamesCovering = async (
  pagePath: string,
): Promise<ReadonlyArray<RenameRange>> => {
  const renames = await PageOperation.find(subRenameFilter, {
    fromPath: 1,
    toPath: 1,
  }).lean();
  return renames.flatMap(({ fromPath, toPath }) => {
    if (toPath == null) {
      return [];
    }
    const rename: RenameRange = { fromPath, toPath };
    return isUnderRenameRange(pagePath, rename) ? [rename] : [];
  });
};

const renamesOver = async (
  pagePath: string,
): Promise<ReadonlyArray<RenameRange>> => {
  const renames = await PageOperation.find(
    { $or: [runningRenameFilter(), stoppedRenameFilter()] },
    { fromPath: 1, toPath: 1 },
  ).lean();
  return renames.flatMap(({ fromPath, toPath }) =>
    toPath != null && isUnderRenameRange(pagePath, { fromPath, toPath })
      ? [{ fromPath, toPath }]
      : [],
  );
};

export const createRenameGate = (): RenameGate => ({
  admit,
  admitMany,
  takeOverStuckChanges,
  releaseTakenOver,
  renamesCovering,
  renamesOver,
});

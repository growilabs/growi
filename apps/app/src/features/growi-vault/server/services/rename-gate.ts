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
  /** Held by these running renames; recorded on them. */
  | {
      readonly kind: 'held';
      readonly pagePath: string;
      readonly renames: ReadonlyArray<RenameRange>;
    };

export interface RenameGate {
  /** Reads the page's current path and either admits it or holds it. */
  admit(pageId: string): Promise<Admission>;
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

const runningRenameFilter = (): FilterQuery<PageOperationDocument> => ({
  actionType: PageActionType.Rename,
  actionStage: PageActionStage.Sub,
  unprocessableExpiryDate: {
    $gt: new Date(Date.now() - RENAME_STUCK_GRACE_MS),
  },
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

// Re-read after a non-held decision: see design.md (RenameGate, admit).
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

export const createRenameGate = (): RenameGate => ({ admit });

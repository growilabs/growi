import { PageModel } from '../../models/page.js';
import { VaultPagePlacementModel } from '../../models/vault-page-placement.js';
import { writeRevisionBlobs } from '../vault-namespace-builder.js';
import { planPlacement } from './placement-plan.js';
import { resolvePlacement } from './placement-rule.js';
import type {
  DesiredPlacement,
  PageRecord,
  PlacementPlanResult,
  PlacementRecord,
  PlacementTarget,
  PlanInput,
  ResolvedPlacement,
} from './types.js';

interface Batch {
  readonly pages: ReadonlyMap<string, PageRecord | null>;
  readonly records: ReadonlyMap<string, PlacementRecord>;
}

const NONE: DesiredPlacement = { kind: 'none' };

const targetsOf = (resolved: ResolvedPlacement): readonly PlacementTarget[] =>
  resolved.kind === 'placed' ? resolved.targets : [];

/** `a/b/c.md` -> `a`, `a/b`: the paths that must be folders for the target to be written. */
const ancestorPaths = ({
  namespace,
  filePath,
}: PlacementTarget): PlacementTarget[] => {
  const segments = filePath.split('/');
  return segments.slice(1).map((_, depth) => ({
    namespace,
    filePath: segments.slice(0, depth + 1).join('/'),
  }));
};

/**
 * Adds to the batch every page recorded at an ancestor path of a target the batch is placed
 * at, read again from the DB, and repeats for the pages added (research.md P21).
 */
async function withAncestorFileOwners(batch: Batch): Promise<Batch> {
  const pages = new Map(batch.pages);
  const records = new Map(batch.records);
  let added: readonly (PageRecord | null)[] = [...batch.pages.values()];
  while (added.length > 0) {
    const ancestors = added.flatMap((page) =>
      targetsOf(resolvePlacement(page)).flatMap(ancestorPaths),
    );
    // biome-ignore lint/performance/noAwaitInLoops: each round reads the owners of the previous round's targets
    const claimants = await VaultPagePlacementModel.findClaimants(ancestors);
    const owners = claimants.filter((owner) => !pages.has(owner.pageId));
    if (owners.length === 0) {
      break;
    }
    const found = await PageModel.findRecordsByIds(
      owners.map((owner) => owner.pageId),
    );
    const foundById = new Map(found.map((page) => [page._id, page]));
    added = owners.map((owner) => {
      const page = foundById.get(owner.pageId) ?? null;
      pages.set(owner.pageId, page);
      records.set(owner.pageId, owner);
      return page;
    });
  }
  return { pages, records };
}

// A record's blob is trusted only when its last placement was narrowed (research.md P19).
const needsBody = (
  record: PlacementRecord | undefined,
  revisionId: string,
): boolean =>
  record == null || record.revisionId !== revisionId || record.blobOid == null;

const targetKey = ({ namespace, filePath }: PlacementTarget): string =>
  `${namespace}\0${filePath}`;

const isSubset = (
  targets: readonly PlacementTarget[],
  of: readonly PlacementTarget[],
): boolean => {
  const keys = new Set(of.map(targetKey));
  return targets.every((target) => keys.has(targetKey(target)));
};

/**
 * pageId -> revisionId of the other claimants whose content is known (research.md P20):
 * the record shows a narrowed placement, and the page's current DB record still places
 * it at every recorded target with the recorded revision. Any other claimant may be about
 * to leave, or may never have been written, so it must not own a target. A target only
 * the DB has (not placed yet, or lost to a folder) does not count against it.
 */
async function claimantsWithKnownContent(
  claimants: readonly PlacementRecord[],
): Promise<ReadonlyMap<string, string>> {
  const narrowed = claimants.filter((claimant) => claimant.blobOid != null);
  if (narrowed.length === 0) {
    return new Map();
  }
  const pages = await PageModel.findRecordsByIds(
    narrowed.map((claimant) => claimant.pageId),
  );
  const pagesById = new Map(pages.map((page) => [page._id, page]));
  const known = new Map<string, string>();
  for (const claimant of narrowed) {
    const placement = resolvePlacement(pagesById.get(claimant.pageId) ?? null);
    if (
      placement.kind === 'placed' &&
      placement.revisionId === claimant.revisionId &&
      isSubset(claimant.targets, placement.targets)
    ) {
      known.set(claimant.pageId, placement.revisionId);
    }
  }
  return known;
}

interface LoadedPlanInput {
  readonly input: PlanInput;
  /** pageId -> revisionId, for the desired pages whose blob is reused from their record. */
  readonly reused: ReadonlyMap<string, string>;
}

/**
 * Reads everything planPlacement needs for the given pages and writes the blobs it may
 * place: the bodies of pages whose recorded blob cannot be reused, and the bodies of the
 * other pages claiming a target the plan touches, whose recorded blobs are not trusted.
 * A page whose body is missing gets no placement (req 5.2); another claimant whose body
 * is missing or was never placed is passed with no blob (research.md P20).
 */
async function loadPlanInput(
  pages: ReadonlyMap<string, PageRecord | null>,
  records: ReadonlyMap<string, PlacementRecord>,
): Promise<LoadedPlanInput> {
  const batch = await withAncestorFileOwners({ pages, records });
  const resolved = new Map(
    [...batch.pages].map(([pageId, page]) => [pageId, resolvePlacement(page)]),
  );
  const desiredTargets = [...resolved.values()].flatMap(targetsOf);
  const recordedTargets = [...batch.records.values()].flatMap(
    (record) => record.targets,
  );
  const outsideBatch = (record: PlacementRecord): boolean =>
    !batch.pages.has(record.pageId);
  const [claimants, folderClaimants] = await Promise.all([
    VaultPagePlacementModel.findClaimants([
      ...desiredTargets,
      ...recordedTargets,
    ]),
    VaultPagePlacementModel.findUnderFolders(desiredTargets),
  ]);
  const otherClaimants = claimants.filter(outsideBatch);
  const knownClaimants = await claimantsWithKnownContent(otherClaimants);

  const revisionIds = new Set<string>();
  for (const [pageId, placement] of resolved) {
    if (
      placement.kind === 'placed' &&
      needsBody(batch.records.get(pageId), placement.revisionId)
    ) {
      revisionIds.add(placement.revisionId);
    }
  }
  for (const revisionId of knownClaimants.values()) {
    revisionIds.add(revisionId);
  }
  const blobOids =
    revisionIds.size > 0
      ? await writeRevisionBlobs([...revisionIds])
      : new Map<string, string>();

  const desired = new Map<string, DesiredPlacement>();
  const reused = new Map<string, string>();
  for (const [pageId, placement] of resolved) {
    const record = batch.records.get(pageId);
    const page = batch.pages.get(pageId);
    if (placement.kind !== 'placed' || page == null) {
      desired.set(pageId, NONE);
      continue;
    }
    const blobOid = needsBody(record, placement.revisionId)
      ? blobOids.get(placement.revisionId)
      : record?.blobOid;
    if (blobOid == null) {
      desired.set(pageId, NONE);
      continue;
    }
    if (!needsBody(record, placement.revisionId)) {
      reused.set(pageId, placement.revisionId);
    }
    desired.set(pageId, { ...placement, pagePath: page.path, blobOid });
  }

  const knownRevisionBlob = (revisionId: string | undefined): string | null =>
    revisionId == null ? null : (blobOids.get(revisionId) ?? null);

  // Every page recorded at an ancestor path of a desired target is in `desired`, as
  // planPlacement requires.
  const input: PlanInput = {
    desired,
    records: batch.records,
    otherClaimants: otherClaimants.map((claimant) => ({
      ...claimant,
      blobOid: knownRevisionBlob(knownClaimants.get(claimant.pageId)),
    })),
    folderClaimants: folderClaimants.filter(outsideBatch),
  };
  return { input, reused };
}

const writtenBlobs = (plan: PlacementPlanResult): Set<string> =>
  new Set(
    [...plan.changes.values()].flatMap((changes) =>
      changes.flatMap((change) =>
        change.kind === 'write' ? [change.blobOid] : [],
      ),
    ),
  );

/**
 * Reads the given pages and their placement from the DB and plans their placement. A
 * blob a write reuses from a record is written again from its revision first: no tree
 * may refer to it yet (a claimant that did not own its target), so gc may have pruned
 * it; writing it again also renews it against a gc running meanwhile. A page whose body
 * is gone by then is planned again with no placement (req 5.2).
 */
export async function planFromDb(
  pages: ReadonlyMap<string, PageRecord | null>,
  records: ReadonlyMap<string, PlacementRecord>,
): Promise<{ readonly input: PlanInput; readonly plan: PlacementPlanResult }> {
  const loaded = await loadPlanInput(pages, records);
  let input = loaded.input;
  const unrenewed = new Map(loaded.reused);
  for (;;) {
    const plan = planPlacement(input);
    const written = writtenBlobs(plan);
    const renewing = [...unrenewed].filter(([pageId]) => {
      const desired = input.desired.get(pageId);
      return desired?.kind === 'placed' && written.has(desired.blobOid);
    });
    if (renewing.length === 0) {
      return { input, plan };
    }
    // biome-ignore lint/performance/noAwaitInLoops: a page dropped below may hand its target to another reused blob
    const renewed = await writeRevisionBlobs(renewing.map(([, rev]) => rev));
    const gone = new Set<string>();
    // A revision body never changes, so a renewed blob has the reused blob's id and the plan stands.
    for (const [pageId, revisionId] of renewing) {
      unrenewed.delete(pageId);
      if (!renewed.has(revisionId)) {
        gone.add(pageId);
      }
    }
    if (gone.size === 0) {
      return { input, plan };
    }
    input = {
      ...input,
      desired: new Map(
        [...input.desired].map(([pageId, desired]) => [
          pageId,
          gone.has(pageId) ? NONE : desired,
        ]),
      ),
    };
  }
}

import { ancestorPaths } from './placement-targets.js';
import type {
  FileChange,
  PlacementPlanResult,
  PlacementRecord,
  PlacementTarget,
  PlanInput,
} from './types.js';

/** A page's claim on a target, with the content it would put there. */
interface Claim {
  readonly pageId: string;
  readonly revisionId: string | null;
  readonly blobOid: string | null;
}

/** A claim whose content can be placed. */
interface PlaceableClaim extends Claim {
  readonly blobOid: string;
}

/** The pages claiming one target before and after this plan. */
interface TargetClaims {
  readonly current: Claim[];
  readonly next: PlaceableClaim[];
  /** Some record lists the target, whatever its content, so its file may be in git. */
  recorded: boolean;
}

/**
 * The page whose content is placed at a target several pages claim.
 * Page ids are lowercase 24-digit hex, so string order is ObjectId order (oldest page first).
 */
export const pickOwner = (claimantPageIds: readonly string[]): string => {
  if (claimantPageIds.length === 0) {
    throw new Error('pickOwner needs at least one claimant');
  }
  return claimantPageIds.reduce((min, id) => (id < min ? id : min));
};

// Callers pass at least one claim.
const ownerClaim = <C extends Claim>(claims: readonly C[]): C =>
  claims.reduce((owner, claim) =>
    pickOwner([owner.pageId, claim.pageId]) === owner.pageId ? owner : claim,
  );

// A recorded blob is trusted only with the same revision: a widened record keeps the old
// revision while git may already hold a newer write.
const isSameContent = (a: Claim, b: Claim): boolean =>
  a.pageId === b.pageId &&
  a.revisionId === b.revisionId &&
  a.blobOid != null &&
  a.blobOid === b.blobOid;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortByKey = <V>(map: ReadonlyMap<string, V>): [string, V][] =>
  [...map].sort(([a], [b]) => compare(a, b));

const byNamespaceAndFilePath = (
  a: PlacementTarget,
  b: PlacementTarget,
): number =>
  compare(a.namespace, b.namespace) || compare(a.filePath, b.filePath);

/**
 * The directories, per namespace, that hold a claimed file at any depth once this plan is
 * applied: the desired targets of the pages in the plan, and every recorded target of the
 * other pages, whatever their content (research.md P21). Counting claims of unknown content
 * errs toward keeping a file out, never toward a file/folder conflict in the tree.
 */
const claimedDirectories = (
  input: PlanInput,
  others: readonly PlacementRecord[],
): ReadonlyMap<string, ReadonlySet<string>> => {
  const directories = new Map<string, Set<string>>();
  const add = (target: PlacementTarget): void => {
    const { namespace } = target;
    const inNamespace = directories.get(namespace) ?? new Set<string>();
    directories.set(namespace, inNamespace);
    for (const ancestor of ancestorPaths(target)) {
      inNamespace.add(ancestor.filePath);
    }
  };
  for (const desired of input.desired.values()) {
    if (desired.kind === 'placed') {
      desired.targets.forEach(add);
    }
  }
  for (const other of others) {
    other.targets.forEach(add);
  }
  return directories;
};

const decideChange = (
  filePath: string,
  { current, next, recorded }: TargetClaims,
  isDirectory: boolean,
): FileChange | null => {
  // The folder wins: a file recorded here leaves git before the folder is written.
  if (isDirectory) {
    return recorded ? { kind: 'delete', filePath } : null;
  }
  if (next.length === 0) {
    return { kind: 'delete', filePath };
  }
  const owner = ownerClaim(next);
  if (current.length > 0 && isSameContent(ownerClaim(current), owner)) {
    return null;
  }
  return { kind: 'write', filePath, blobOid: owner.blobOid };
};

/**
 * Decides the file changes, per namespace, that bring every target touched by the desired
 * pages to its new owner's content, and the targets each desired page holds afterwards. A
 * target touched is one the desired pages are placed at or are recorded at; every recorded
 * target is a removal candidate. A file target is not placed while a claim stands under it
 * as a folder. Targets whose owner and content stay the same are left out of the changes,
 * and so are namespaces with no change.
 */
export const planPlacement = (input: PlanInput): PlacementPlanResult => {
  const touched = new Map<string, Map<string, TargetClaims>>();
  const claimsAt = ({ namespace, filePath }: PlacementTarget): TargetClaims => {
    const byFilePath = touched.get(namespace) ?? new Map();
    touched.set(namespace, byFilePath);
    const claims = byFilePath.get(filePath) ?? {
      current: [],
      next: [],
      recorded: false,
    };
    byFilePath.set(filePath, claims);
    return claims;
  };

  for (const [pageId, desired] of input.desired) {
    const record = input.records.get(pageId);
    if (record != null) {
      for (const target of record.targets) {
        const claims = claimsAt(target);
        claims.current.push(record);
        claims.recorded = true;
      }
    }
    if (desired.kind === 'placed') {
      for (const target of desired.targets) {
        claimsAt(target).next.push({
          pageId,
          revisionId: desired.revisionId,
          blobOid: desired.blobOid,
        });
      }
    }
  }

  // Pages in the plan count only by their desired placement; each other page counts once.
  const seen = new Set(input.desired.keys());
  const others: PlacementRecord[] = [];
  for (const other of [...input.otherClaimants, ...input.folderClaimants]) {
    if (!seen.has(other.pageId)) {
      seen.add(other.pageId);
      others.push(other);
    }
  }

  for (const { pageId, revisionId, blobOid, targets } of others) {
    for (const target of targets) {
      const claims = touched.get(target.namespace)?.get(target.filePath);
      if (claims == null) {
        continue;
      }
      claims.recorded = true;
      // A claimant whose content is unknown (inserted by widen and not yet written, or with
      // no body) neither owns a target nor keeps its file; its own placement rewrites it.
      if (blobOid != null) {
        const claim: PlaceableClaim = { pageId, revisionId, blobOid };
        claims.current.push(claim);
        claims.next.push(claim);
      }
    }
  }

  const directories = claimedDirectories(input, others);
  const isLostToFolder = ({ namespace, filePath }: PlacementTarget): boolean =>
    directories.get(namespace)?.has(filePath) ?? false;

  const changes = new Map<string, readonly FileChange[]>();
  for (const [namespace, byFilePath] of sortByKey(touched)) {
    const changesHere = sortByKey(byFilePath)
      .map(([filePath, claims]) =>
        decideChange(filePath, claims, isLostToFolder({ namespace, filePath })),
      )
      .filter((change) => change != null);
    if (changesHere.length > 0) {
      changes.set(namespace, changesHere);
    }
  }

  const placedTargets = new Map(
    sortByKey(input.desired).map(([pageId, desired]) => [
      pageId,
      desired.kind === 'placed'
        ? desired.targets
            .filter((target) => !isLostToFolder(target))
            .sort(byNamespaceAndFilePath)
        : [],
    ]),
  );

  return { changes, placedTargets };
};

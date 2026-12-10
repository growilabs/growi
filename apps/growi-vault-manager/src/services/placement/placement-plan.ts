import type { FileChange, PlacementTarget, PlanInput } from './types.js';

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

const sortByKey = <V>(map: ReadonlyMap<string, V>): [string, V][] =>
  [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const decideChange = (
  filePath: string,
  { current, next }: TargetClaims,
): FileChange | null => {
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
 * pages to its new owner's content. A target touched is one the desired pages are placed at
 * or are recorded at; every recorded target is a removal candidate. Targets whose owner and
 * content stay the same are left out, and so are namespaces with no change.
 */
export const planPlacement = (
  input: PlanInput,
): ReadonlyMap<string, readonly FileChange[]> => {
  const touched = new Map<string, Map<string, TargetClaims>>();
  const claimsAt = ({ namespace, filePath }: PlacementTarget): TargetClaims => {
    const byFilePath = touched.get(namespace) ?? new Map();
    touched.set(namespace, byFilePath);
    const claims = byFilePath.get(filePath) ?? { current: [], next: [] };
    byFilePath.set(filePath, claims);
    return claims;
  };

  for (const [pageId, desired] of input.desired) {
    const record = input.records.get(pageId);
    if (record != null) {
      for (const target of record.targets) {
        claimsAt(target).current.push(record);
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

  const seen = new Set(input.desired.keys());
  for (const other of input.otherClaimants) {
    if (seen.has(other.pageId)) {
      continue;
    }
    seen.add(other.pageId);
    const { pageId, revisionId, blobOid } = other;
    // A claimant whose content is unknown (inserted by widen and not yet written, or with no
    // body) neither owns a target nor keeps its file; its own placement rewrites it.
    if (blobOid == null) {
      continue;
    }
    const claim: PlaceableClaim = { pageId, revisionId, blobOid };
    for (const target of other.targets) {
      const claims = touched.get(target.namespace)?.get(target.filePath);
      claims?.current.push(claim);
      claims?.next.push(claim);
    }
  }

  const result = new Map<string, readonly FileChange[]>();
  for (const [namespace, byFilePath] of sortByKey(touched)) {
    const changes = sortByKey(byFilePath)
      .map(([filePath, claims]) => decideChange(filePath, claims))
      .filter((change) => change != null);
    if (changes.length > 0) {
      result.set(namespace, changes);
    }
  }
  return result;
};

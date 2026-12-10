/** The fields of a GROWI page that decide where its file is placed. */
export interface PageRecord {
  readonly _id: string;
  readonly path: string;
  /** undefined when the pages document lacks the field; treated as an unknown grant. */
  readonly grant: number | undefined;
  readonly grantedUserIds: readonly string[];
  readonly grantedGroupIds: readonly string[];
  readonly revisionId: string | null;
  readonly isEmpty: boolean;
}

export interface PlacementTarget {
  readonly namespace: string;
  readonly filePath: string;
}

export type ResolvedPlacement =
  | {
      readonly kind: 'placed';
      readonly revisionId: string;
      readonly targets: readonly PlacementTarget[];
    }
  | { readonly kind: 'none' };

export interface PlacementRecord {
  readonly pageId: string;
  readonly pagePath: string; // the page path when last placed
  readonly revisionId: string | null; // revision whose body was placed
  readonly blobOid: string | null; // blob of that body
  readonly targets: readonly PlacementTarget[];
}

/** Desired state of one page, with its content already written as a blob. */
export type DesiredPlacement =
  | {
      readonly kind: 'placed';
      readonly pagePath: string;
      readonly revisionId: string;
      readonly blobOid: string;
      readonly targets: readonly PlacementTarget[];
    }
  | { readonly kind: 'none' };

export interface PlanInput {
  readonly desired: ReadonlyMap<string, DesiredPlacement>; // pageId -> desired
  readonly records: ReadonlyMap<string, PlacementRecord>; // pageId -> current record
  /** Other pages claiming any target this plan touches, with blobs freshly written from their revisions. */
  readonly otherClaimants: readonly PlacementRecord[];
}

export type FileChange =
  | {
      readonly kind: 'write';
      readonly filePath: string;
      readonly blobOid: string;
    }
  | { readonly kind: 'delete'; readonly filePath: string };

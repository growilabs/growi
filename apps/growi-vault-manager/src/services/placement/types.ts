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

/** The placement of a page with no file; shared by ResolvedPlacement and DesiredPlacement. */
export const NONE = { kind: 'none' } as const;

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
  /** Other pages' records with a target under `T/` for some file target T this plan may write (folder-wins rule). */
  readonly folderClaimants: readonly PlacementRecord[];
}

export interface PlacementPlanResult {
  /** namespace -> file changes; a namespace with no change is absent. */
  readonly changes: ReadonlyMap<string, readonly FileChange[]>;
  /**
   * pageId -> the targets the page holds once the changes are applied, for every page in
   * `desired`, sorted by namespace and file path: its desired targets except file targets
   * lost to a folder (research.md P21). A page with no placement gets an empty list. A shared
   * target counts for every claimant, as its file is there with the owner's content.
   */
  readonly placedTargets: ReadonlyMap<string, readonly PlacementTarget[]>;
}

export type FileChange =
  | {
      readonly kind: 'write';
      readonly filePath: string;
      readonly blobOid: string;
    }
  | { readonly kind: 'delete'; readonly filePath: string };

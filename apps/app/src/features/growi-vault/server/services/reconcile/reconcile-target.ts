import { resolveGroupIds } from '../reader-identity';

/** The slice of the Page model the target lookup needs. */
export interface ReconcileTargetPageModel {
  findOne(
    filter: Record<string, unknown>,
    projection: Record<string, unknown>,
  ): {
    lean(): Promise<{ descendantCount?: number | null } | null>;
  };
  generateGrantCondition(
    user: { _id: string },
    userGroups: string[],
    includeAnyoneWithTheLink: boolean,
    showPagesRestrictedByOwner: boolean,
    showPagesRestrictedByGroup: boolean,
  ): Record<string, unknown>;
}

export interface ReconcileTarget {
  readonly descendantCount: number;
}

export interface ReconcileTargetFinder {
  /**
   * The root page of a reconcile, or null when there is no page at the path
   * or a general user may not reconcile it: both answer the same (req 8.6).
   */
  findReconcilableTarget(
    targetPath: string,
    userId: string,
    isAdmin: boolean,
  ): Promise<ReconcileTarget | null>;
}

export function createReconcileTargetFinder(deps: {
  pageModel: ReconcileTargetPageModel;
}): ReconcileTargetFinder {
  const { pageModel } = deps;

  async function filterFor(
    targetPath: string,
    userId: string,
    isAdmin: boolean,
  ): Promise<Record<string, unknown>> {
    if (isAdmin) {
      return { path: targetPath };
    }
    // A general user may reconcile a page they can view, not counting
    // "anyone with the link" pages; empty pages are included.
    const groupIds = await resolveGroupIds(userId);
    return {
      $and: [
        { path: targetPath },
        pageModel.generateGrantCondition(
          { _id: userId },
          groupIds,
          false,
          false,
          false,
        ),
      ],
    };
  }

  return {
    async findReconcilableTarget(targetPath, userId, isAdmin) {
      const page = await pageModel
        .findOne(await filterFor(targetPath, userId, isAdmin), {
          descendantCount: 1,
        })
        .lean();
      return page == null
        ? null
        : { descendantCount: page.descendantCount ?? 0 };
    },
  };
}

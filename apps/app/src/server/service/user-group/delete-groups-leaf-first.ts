import type { GroupNode } from './group-store';

/**
 * Split groups into batches ordered deepest-first.
 * Depth is measured inside the given set, so a group whose parent is not in the set counts as a root.
 */
export const partitionLeafFirst = <T extends GroupNode>(
  groups: readonly T[],
): T[][] => {
  const parentIdById = new Map(groups.map((g) => [g.id, g.parentId]));
  const depthById = new Map<string, number>();

  const depthOf = (id: string): number => {
    const cached = depthById.get(id);
    if (cached != null) {
      return cached;
    }
    // walk up inside the set; `visited` guards against a corrupted parent cycle
    const visited = new Set<string>();
    let depth = 0;
    let currentId: string | null | undefined = parentIdById.get(id);
    while (currentId != null && parentIdById.has(currentId)) {
      if (visited.has(currentId)) {
        break;
      }
      visited.add(currentId);
      depth += 1;
      currentId = parentIdById.get(currentId);
    }
    depthById.set(id, depth);
    return depth;
  };

  const batches = new Map<number, T[]>();
  for (const group of groups) {
    const depth = depthOf(group.id);
    batches.set(depth, [...(batches.get(depth) ?? []), group]);
  }

  return [...batches.entries()]
    .sort(([a], [b]) => b - a)
    .map(([, batch]) => batch);
};

type DeleteManyDelegate = {
  deleteMany(args: {
    where: { id: { in: string[] } };
  }): PromiseLike<{ count: number }>;
};

/**
 * Prisma rejects (P2014) deleting a group while a child still references it, even when the child is
 * part of the same deleteMany, so groups are deleted one depth level at a time, leaves first.
 */
export const deleteGroupsLeafFirst = async (
  delegate: DeleteManyDelegate,
  groups: readonly GroupNode[],
): Promise<{ deletedCount: number }> => {
  let deletedCount = 0;
  for (const batch of partitionLeafFirst(groups)) {
    const { count } = await delegate.deleteMany({
      where: { id: { in: batch.map((g) => g.id) } },
    });
    deletedCount += count;
  }
  return { deletedCount };
};

export type GroupNode = { id: string; parentId: string | null };

/**
 * The operations on one kind of group (UserGroup / ExternalUserGroup) that group deletion needs.
 * A store bundles a group collection with its matching relation collection, so callers cannot mix them up.
 */
export type GroupStore<G extends GroupNode> = {
  findById(id: string): Promise<G | null>;
  findWithDescendants(roots: G[]): Promise<G[]>;
  deleteLeafFirst(groups: G[]): Promise<{ deletedCount: number }>;
  removeRelations(groups: G[]): Promise<unknown>;
};

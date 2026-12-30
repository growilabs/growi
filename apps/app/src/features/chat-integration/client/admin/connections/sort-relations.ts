import type { AdminRelationListItem } from '../types';

/**
 * Active relations first, disconnected ones last; the original order is kept
 * within each state.
 */
export const sortRelations = (
  relations: readonly AdminRelationListItem[],
): readonly AdminRelationListItem[] => [
  ...relations.filter((relation) => relation.state === 'active'),
  ...relations.filter((relation) => relation.state !== 'active'),
];

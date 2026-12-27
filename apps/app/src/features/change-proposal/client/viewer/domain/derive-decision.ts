import type {
  ChangeProposalView,
  OperationView,
  PerPageNotificationsView,
  ViewerRole,
} from '../../../interfaces';

export type DecisionRole = Exclude<ViewerRole, 'other'>;

export type OperationDecisionState = 'approvable' | 'awaiting-apply';

export const deriveDecisionRole = (
  viewerRole: ViewerRole,
  viewer: { readonly isGuest: boolean; readonly isReadOnly: boolean },
): DecisionRole | null => {
  if (viewer.isGuest || viewer.isReadOnly || viewerRole === 'other') {
    return null;
  }
  return viewerRole;
};

// A pending operation is only returned while the proposal is open, so the
// lifecycle needs no separate check.
export const deriveOperationDecision = (
  operation: OperationView,
): OperationDecisionState | null => {
  if (operation.status !== 'pending') {
    return null;
  }
  return operation.approval != null ? 'awaiting-apply' : 'approvable';
};

// What a discard ends: also those approved but not applied yet.
export const selectPendingOperations = (
  operations: readonly OperationView[],
): readonly OperationView[] =>
  operations.filter((operation) => deriveOperationDecision(operation) != null);

export const selectApprovableOperations = (
  operations: readonly OperationView[],
): readonly OperationView[] =>
  operations.filter(
    (operation) => deriveOperationDecision(operation) === 'approvable',
  );

// Mirrors core's page grouping on approve: a create has no page yet, so its
// path stands in for the page identity. Undefined when the identity is missing,
// so that two unidentifiable operations never match.
const pageKeyOf = (operation: OperationView): string | undefined => {
  if (operation.type === 'create') {
    return operation.path != null ? `path:${operation.path}` : undefined;
  }
  return operation.page != null ? `page:${operation.page.id}` : undefined;
};

export const hasSamePageApprovable = (
  operation: OperationView,
  operations: readonly OperationView[],
): boolean => {
  const key = pageKeyOf(operation);
  if (key == null) {
    return false;
  }
  return selectApprovableOperations(operations).some(
    (other) => other.key !== operation.key && pageKeyOf(other) === key,
  );
};

// null: the setting is only read, or not shown at all.
export const selectSwitchablePerPageNotifications = (
  { requesterState }: Pick<ChangeProposalView, 'requesterState'>,
  role: DecisionRole | null,
): PerPageNotificationsView | null => {
  if (role !== 'requester' || requesterState?.lifecycle !== 'open') {
    return null;
  }
  const { perPageNotifications } = requesterState;
  return perPageNotifications.isEnabledBySettings ? perPageNotifications : null;
};

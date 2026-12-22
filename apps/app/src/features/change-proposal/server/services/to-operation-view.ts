import type {
  OperationRecord,
  OperationView,
  ProposalLinkView,
  Revertability,
  ViewerRole,
} from '../../interfaces';
import type {
  OperationDecisionViews,
  ReviewTargetValues,
} from './review-views';

export type OperationViewExtras = {
  readonly role: ViewerRole;
  readonly page?: { readonly id: string; readonly path: string };
  // Returned as `path` for edit and delete-completely only; create keeps its own path.
  readonly path?: string;
  readonly revertability?: Revertability;
  readonly linkedProposals?: readonly ProposalLinkView[];
  // Set by the caller for a reviewer's decision target and for the requester's
  // pending operations; the requester takes baseIsLatest from it, never order.
  readonly reviewTarget?: ReviewTargetValues;
  readonly decisions?: OperationDecisionViews;
};

const typeSpecificFields = (
  op: OperationRecord,
  showsBody: boolean,
  path: string | undefined,
): Partial<OperationView> => {
  const suppliedPath = path == null ? {} : { path };
  switch (op.type) {
    case 'edit':
      return {
        baseRevisionId: op.baseRevisionId,
        ...suppliedPath,
        ...(showsBody ? { proposedBody: op.body } : {}),
      };
    case 'create':
      return {
        path: op.path,
        ...(showsBody ? { proposedBody: op.body } : {}),
      };
    case 'move':
      return { fromPath: op.fromPath, toPath: op.toPath };
    case 'delete-completely':
      return suppliedPath;
  }
};

// The requester's order is the stored index; a reviewer's is a rank among what
// they see, given on decision targets only (Req 19.2). Both get the base
// freshness, so a requester who may approve sees the same warning.
const participantFields = (
  op: OperationRecord,
  { role, reviewTarget, decisions }: OperationViewExtras,
): Partial<OperationView> => {
  if (role === 'other') {
    return {};
  }
  const baseIsLatest =
    reviewTarget?.baseIsLatest == null
      ? {}
      : { baseIsLatest: reviewTarget.baseIsLatest };
  if (role === 'requester') {
    return { index: op.index, order: op.index, ...baseIsLatest, ...decisions };
  }
  return {
    ...(reviewTarget == null ? {} : { order: reviewTarget.order }),
    ...baseIsLatest,
    ...decisions,
  };
};

/**
 * Shapes one already-selected operation for the response. The order index goes
 * to the requester only, since a gap in indices would reveal hidden operations;
 * the proposed body goes to the requester and to a reviewer deciding it.
 */
export const toOperationView = (
  op: OperationRecord,
  extras: OperationViewExtras,
): OperationView => {
  const { role, page, path, revertability, linkedProposals } = extras;
  const showsBody =
    role === 'requester' ||
    (role === 'reviewer' && extras.reviewTarget != null);
  return {
    key: op.key,
    type: op.type,
    status: op.status,
    ...(op.reason == null ? {} : { reason: op.reason }),
    ...(op.appliedAt == null ? {} : { appliedAt: op.appliedAt.toISOString() }),
    ...(page == null ? {} : { page }),
    ...typeSpecificFields(op, showsBody, path),
    ...(op.resultRevisionId == null
      ? {}
      : { resultRevisionId: op.resultRevisionId }),
    ...(op.revertedByProposalId == null
      ? {}
      : { revertedByProposalId: op.revertedByProposalId }),
    ...(op.revertTarget == null ? {} : { revertTarget: op.revertTarget }),
    ...(revertability == null ? {} : { revertability }),
    ...(linkedProposals == null || linkedProposals.length === 0
      ? {}
      : { linkedProposals }),
    ...participantFields(op, extras),
  };
};

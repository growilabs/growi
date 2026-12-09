import { type JSX, useCallback, useId, useState } from 'react';
import Link from 'next/link';
import { useTranslation } from 'next-i18next';

import {
  ACHIEVEMENT_LABEL_KEY,
  buildProposalHref,
  formatProposalShortId,
  PROPOSAL_LIFECYCLE_LABEL_KEYS,
  PROPOSAL_LINK_LABEL_KEYS,
  type ProposalLinkKind,
  REVERT_REFUSAL_REASON_LABEL_KEYS,
  selectRemainingOperations,
  toAchievementPercent,
} from '~/features/change-proposal/client/shared';
import {
  type ApplyResult,
  BASED_ON_ELIGIBLE_STATUSES,
  type BasedOnRelation,
  type ChangeProposalView,
  type OperationView,
  type RevertResult,
} from '~/features/change-proposal/interfaces';

import { useAiRecord } from '../record';
import type { ActionResult } from '../shared';
import { buildBasedOnRequest } from './build-based-on-request';
import { groupOperationsByPage } from './group-operations-by-page';
import { OperationRow } from './OperationRow';
import {
  actionErrorLabelKeyOf,
  type OperationOutcome,
  outcomesOfApply,
  outcomesOfRevert,
} from './operation-outcomes';
import { useChangeProposal } from './use-change-proposal';
import {
  type SendChatMessage,
  useSendBasedOnRequest,
} from './use-send-based-on-request';

type Failure = {
  readonly kind: 'action' | 'per-page-notifications';
  readonly reasonKey?: string;
};

const ProposalLink = ({
  kind,
  proposalId,
}: {
  readonly kind: ProposalLinkKind;
  readonly proposalId: string;
}): JSX.Element => {
  const { t } = useTranslation();
  return (
    <span className="small">
      {t(PROPOSAL_LINK_LABEL_KEYS[kind])}:{' '}
      <Link href={buildProposalHref(proposalId)}>
        {formatProposalShortId(proposalId)}
      </Link>
    </span>
  );
};

const headerLabelOf = (
  t: (key: string, options?: { percent: number }) => string,
  proposal: ChangeProposalView,
): string | null => {
  const state = proposal.requesterState;
  if (state == null) {
    return null;
  }
  const percent =
    state.lifecycle === 'settled' && state.achievement != null
      ? toAchievementPercent(state.achievement)
      : null;
  return percent == null
    ? t(PROPOSAL_LIFECYCLE_LABEL_KEYS[state.lifecycle])
    : t(ACHIEVEMENT_LABEL_KEY, { percent });
};

type Props = {
  readonly proposalId: string;
  readonly sendMessage: SendChatMessage;
};

export const ProposalCard = ({
  proposalId,
  sendMessage,
}: Props): JSX.Element | null => {
  const { t } = useTranslation();
  const toggleId = useId();
  const {
    data,
    isMutating,
    approve,
    skip,
    discard,
    revert,
    setPerPageNotifications,
  } = useChangeProposal(proposalId);
  const { data: recordData } = useAiRecord(proposalId);
  const sendRequest = useSendBasedOnRequest(sendMessage);
  const [outcomes, setOutcomes] = useState<
    ReadonlyMap<string, OperationOutcome>
  >(new Map());
  const [isApplyInProgress, setIsApplyInProgress] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const runAction = useCallback(
    async <T,>(
      request: () => Promise<ActionResult<T>>,
      onSuccess: (value: T) => void,
      failureKind: Failure['kind'] = 'action',
    ) => {
      setFailure(null);
      setOutcomes(new Map());
      setIsApplyInProgress(false);
      const result = await request();
      if (result.ok) {
        onSuccess(result.value);
      } else {
        setFailure({
          kind: failureKind,
          reasonKey: actionErrorLabelKeyOf(result.error.code),
        });
      }
    },
    [],
  );

  const onApplied = useCallback((result: ApplyResult) => {
    setOutcomes(outcomesOfApply(result));
    setIsApplyInProgress(result.type === 'in-progress');
  }, []);
  const onReverted = useCallback((result: RevertResult) => {
    setOutcomes(outcomesOfRevert(result));
  }, []);
  const ignore = useCallback(() => undefined, []);

  if (data?.type !== 'found') {
    return null;
  }
  const proposal = data.proposal;
  const state = proposal.requesterState;
  const isOpen = state?.lifecycle === 'open';
  const isFromChat = proposal.entry === 'ai-chat';
  const remaining = selectRemainingOperations(proposal.operations);
  const hasPending = proposal.operations.some((op) => op.status === 'pending');
  const hasRevertible = proposal.operations.some(
    (op) => op.revertability?.revertible === true,
  );
  const notifications = state?.perPageNotifications;
  const summary =
    recordData?.type === 'found' ? recordData.record.summary : undefined;

  const requestFromAi = (
    relation: BasedOnRelation,
    operations: readonly OperationView[],
  ) =>
    sendRequest(
      buildBasedOnRequest({
        proposalId,
        relation,
        operations,
        translate: (key, options) => t(key, options),
      }),
    );

  const renderOperationExtras = (operation: OperationView): JSX.Element => {
    const { revertability } = operation;
    const outcome = outcomes.get(operation.key);
    const canRework =
      isFromChat &&
      BASED_ON_ELIGIBLE_STATUSES.rework.includes(operation.status);
    return (
      <div className="d-flex flex-wrap align-items-center gap-2 small">
        {operation.linkedProposals?.map((link) => (
          <ProposalLink
            key={link.proposalId}
            kind={link.relation}
            proposalId={link.proposalId}
          />
        ))}
        {revertability?.revertible === true && (
          <button
            type="button"
            className="btn btn-sm btn-outline-neutral-secondary text-body"
            disabled={isMutating}
            onClick={() => runAction(() => revert([operation.key]), onReverted)}
          >
            {t('change_proposal_chat.revert')}
          </button>
        )}
        {revertability?.revertible === false && (
          <span className="text-muted">
            {t(REVERT_REFUSAL_REASON_LABEL_KEYS[revertability.reason])}
          </span>
        )}
        {canRework && (
          <button
            type="button"
            className="btn btn-sm btn-outline-neutral-secondary text-body"
            disabled={isMutating}
            onClick={() => requestFromAi('rework', [operation])}
          >
            {t('change_proposal_chat.rework.button')}
          </button>
        )}
        {isFromChat && operation.status === 'stale' && (
          <button
            type="button"
            className="btn btn-sm btn-outline-neutral-secondary text-body"
            disabled={isMutating}
            onClick={() => requestFromAi('follow-up', [operation])}
          >
            {t('change_proposal_chat.recreate_with_ai')}
          </button>
        )}
        {outcome != null && (
          <span className="d-inline-flex gap-1">
            <span>{t(outcome.labelKey)}</span>
            {outcome.reasonKey != null && <span>{t(outcome.reasonKey)}</span>}
          </span>
        )}
      </div>
    );
  };

  return (
    <div className="card my-2">
      <div className="card-header d-flex flex-wrap align-items-center gap-2">
        <Link href={buildProposalHref(proposal.id)}>
          {formatProposalShortId(proposal.id)}
        </Link>
        <span className="badge bg-light text-body border">
          {headerLabelOf(t, proposal)}
        </span>
        {proposal.basedOn != null && (
          <ProposalLink
            kind="based-on"
            proposalId={proposal.basedOn.proposalId}
          />
        )}
      </div>
      <div className="card-body d-flex flex-column gap-2">
        {summary != null && <p className="mb-0">{summary}</p>}
        {isOpen && proposal.basedOn?.relation === 'rework' && (
          <div className="small text-muted">
            {t('change_proposal_chat.rework.approval_note')}
          </div>
        )}
        {isOpen && notifications?.isEnabledBySettings === true && (
          <div>
            <div className="form-check form-switch">
              <input
                id={toggleId}
                type="checkbox"
                className="form-check-input"
                checked={notifications.value}
                disabled={isMutating}
                onChange={() =>
                  runAction(
                    () => setPerPageNotifications(!notifications.value),
                    ignore,
                    'per-page-notifications',
                  )
                }
              />
              <label className="form-check-label" htmlFor={toggleId}>
                {t('change_proposal_chat.per_page_notifications.label')}
              </label>
            </div>
            <div className="small text-muted">
              {t('change_proposal_chat.per_page_notifications.help')}
            </div>
          </div>
        )}
        <ul className="list-group">
          {groupOperationsByPage(proposal.operations).map((row) => {
            const pendingOperations = row.operations.filter(
              (op) => op.status === 'pending',
            );
            const pendingKeys = pendingOperations.map((op) => op.key);
            // A pending operation with a reason went back to pending (requirements.md 9.6).
            const isApprovingAgain = pendingOperations.some(
              (op) => op.reason != null,
            );
            return (
              <li
                key={row.rowKey}
                className="list-group-item d-flex flex-column gap-2"
              >
                {row.operations.map((operation) => (
                  <div key={operation.key} className="d-flex flex-column gap-1">
                    <OperationRow operation={operation} />
                    {renderOperationExtras(operation)}
                  </div>
                ))}
                {isOpen && pendingKeys.length > 0 && (
                  <div className="d-flex gap-2">
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      disabled={isMutating}
                      onClick={() =>
                        runAction(() => approve(pendingKeys), onApplied)
                      }
                    >
                      {isApprovingAgain
                        ? t('change_proposal_chat.approve_again')
                        : t('change_proposal_chat.approve')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-neutral-secondary text-body"
                      disabled={isMutating}
                      onClick={() => runAction(() => skip(pendingKeys), ignore)}
                    >
                      {t('change_proposal_chat.skip')}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {isApplyInProgress && (
          <div className="small">
            {t('change_proposal_chat.apply_in_progress')}
          </div>
        )}
        {failure != null && (
          <div className="small text-danger d-flex flex-column">
            <span>
              {failure.kind === 'action'
                ? t('change_proposal_chat.action_failed')
                : t(
                    'change_proposal_chat.per_page_notifications.update_failed',
                  )}
            </span>
            {failure.reasonKey != null && <span>{t(failure.reasonKey)}</span>}
          </div>
        )}
        <div className="d-flex flex-wrap gap-2">
          {isOpen && hasPending && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={isMutating}
              onClick={() => runAction(() => approve(), onApplied)}
            >
              {t('change_proposal_chat.approve_all')}
            </button>
          )}
          {isOpen && (
            <button
              type="button"
              className="btn btn-sm btn-outline-neutral-secondary text-body"
              disabled={isMutating}
              onClick={() => runAction(() => discard(), ignore)}
            >
              {t('change_proposal_chat.discard_rest')}
            </button>
          )}
          {hasRevertible && (
            <button
              type="button"
              className="btn btn-sm btn-outline-neutral-secondary text-body"
              disabled={isMutating}
              onClick={() => runAction(() => revert(), onReverted)}
            >
              {t('change_proposal_chat.revert_all')}
            </button>
          )}
          {isFromChat && remaining.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-outline-neutral-secondary text-body"
              disabled={isMutating}
              onClick={() => requestFromAi('follow-up', remaining)}
            >
              {t('change_proposal_chat.follow_up.button')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

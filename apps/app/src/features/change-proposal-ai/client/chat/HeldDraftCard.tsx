import { type JSX, useId, useState } from 'react';
import { useTranslation } from 'next-i18next';

import type { ConfirmDraftRequest, HeldDraftView } from '../../interfaces';
import {
  confirmErrorLabelKeyOf,
  HOLD_REASON_LABEL_KEYS,
} from './hold-reason-labels';
import { OperationRow } from './OperationRow';
import { ProposalCard } from './ProposalCard';
import { type ConfirmDraftFailure, useHeldDraft } from './use-held-draft';
import { usePlacementCandidates } from './use-placement-candidates';
import type { SendChatMessage } from './use-send-based-on-request';

type HeldOperation = HeldDraftView['operations'][number];
type NarrowerReadPages = HeldDraftView['narrowerReadPages'];

// The refusals core ties to one operation; the server names it by the draft's own key.
const OPERATION_SCOPED_CODES: ReadonlySet<string> = new Set([
  'target_unavailable',
  'base_revision_changed',
]);

type Failure = {
  readonly labelKey: string;
  readonly operationKey?: string;
};

const toFailure = (error: ConfirmDraftFailure): Failure => {
  const labelKey =
    confirmErrorLabelKeyOf(error.code) ?? 'change_proposal_chat.action_failed';
  return error.operationKey != null &&
    error.code != null &&
    OPERATION_SCOPED_CODES.has(error.code)
    ? { labelKey, operationKey: error.operationKey }
    : { labelKey };
};

const PlacementPicker = ({
  draftId,
  operation,
  value,
  disabled,
  onChange,
}: {
  readonly draftId: string;
  readonly operation: HeldOperation;
  readonly value: string | undefined;
  readonly disabled: boolean;
  readonly onChange: (parentPath: string) => void;
}): JSX.Element => {
  const { t } = useTranslation();
  const groupName = useId();
  const { data, error, isLoading } = usePlacementCandidates({
    draftId,
    operationKey: operation.key,
    body: operation.proposedBody ?? '',
  });

  const renderCandidates = (): JSX.Element => {
    if (isLoading) {
      return <div>{t('change_proposal_chat.placement.loading')}</div>;
    }
    if (error != null || data == null || data.length === 0) {
      return <div>{t('change_proposal_chat.placement.none')}</div>;
    }
    return (
      <div>
        {data.map((suggestion) => {
          const id = `${groupName}-${suggestion.path}`;
          return (
            <div key={suggestion.path} className="form-check">
              <input
                id={id}
                type="radio"
                className="form-check-input"
                name={groupName}
                checked={value === suggestion.path}
                disabled={disabled}
                onChange={() => onChange(suggestion.path)}
              />
              <label className="form-check-label" htmlFor={id}>
                {suggestion.label} <code>{suggestion.path}</code>
              </label>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <fieldset className="small">
      <legend className="fs-6 mb-1">
        {t('change_proposal_chat.placement.title')}
      </legend>
      <div className="text-muted">
        {t('change_proposal_chat.placement.description')}
      </div>
      {renderCandidates()}
    </fieldset>
  );
};

type Props = {
  readonly draftId: string;
  readonly sendMessage: SendChatMessage;
};

export const HeldDraftCard = ({
  draftId,
  sendMessage,
}: Props): JSX.Element | null => {
  const { t } = useTranslation();
  const acknowledgeId = useId();
  const { data, isMutating, confirm, cancel } = useHeldDraft(draftId);
  // null until the proposer changes it; the initial selection leaves AI suggestions out (requirements.md 4.7).
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [placements, setPlacements] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  const [isAcknowledged, setIsAcknowledged] = useState(false);
  // The list the server answered with needs_reconfirmation; shown before the refetch lands.
  const [reconfirmList, setReconfirmList] = useState<NarrowerReadPages | null>(
    null,
  );
  const [failure, setFailure] = useState<Failure | null>(null);
  const [confirmedProposalId, setConfirmedProposalId] = useState<string | null>(
    null,
  );

  const draft = data?.type === 'found' ? data.draft : undefined;
  const proposalId =
    confirmedProposalId ??
    (draft?.state === 'proposed' ? draft.proposalId : undefined);
  if (proposalId != null) {
    return <ProposalCard proposalId={proposalId} sendMessage={sendMessage} />;
  }
  if (data?.type === 'not-found' || draft?.state === 'cancelled') {
    return (
      <div className="small text-muted my-2">
        {t('change_proposal_chat.confirm_error.not_held')}
      </div>
    );
  }
  if (
    draft == null ||
    (draft.state !== 'held' && draft.state !== 'proposing')
  ) {
    return null;
  }

  const selected =
    selection ??
    new Set(
      draft.operations.filter((op) => !op.isAiSuggestion).map((op) => op.key),
    );
  const shownList = reconfirmList ?? draft.narrowerReadPages;
  const isAcknowledgementRequired =
    shownList.length > 0 || draft.reasons.includes('read-record-incomplete');
  // A proposing draft whose lease expired can be confirmed again; while the lease is live
  // the server answers not_held and the card refetches.
  const isBusy = isMutating;

  const toggle = (key: string) => {
    const next = new Set(selected);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setSelection(next);
  };

  const removeAndProceed = (key: string) => {
    const next = new Set(selected);
    next.delete(key);
    setSelection(next);
    return proceedWith(next);
  };

  const proceedWith = async (keys: ReadonlySet<string>) => {
    setFailure(null);
    const includeOperationKeys = draft.operations
      .map((op) => op.key)
      .filter((key) => keys.has(key));
    // The server refuses a placement on an operation that is left out.
    const chosenPlacements = includeOperationKeys.flatMap((key) => {
      const parentPath = placements.get(key);
      return parentPath == null ? [] : [{ operationKey: key, parentPath }];
    });
    const request: ConfirmDraftRequest = {
      includeOperationKeys,
      ...(chosenPlacements.length > 0 ? { placements: chosenPlacements } : {}),
      ...(isAcknowledgementRequired && isAcknowledged
        ? {
            acknowledgedNarrowerReads: {
              pageIds: shownList.map((page) => page.pageId),
            },
          }
        : {}),
    };
    const result = await confirm(request);
    if (result.ok) {
      setConfirmedProposalId(result.value.proposalId);
      return;
    }
    if (result.error.code === 'needs_reconfirmation') {
      setReconfirmList(result.error.narrowerReadPages ?? null);
      setIsAcknowledged(false);
      return;
    }
    setFailure(toFailure(result.error));
  };

  const cancelDraft = async () => {
    setFailure(null);
    const result = await cancel();
    if (!result.ok) {
      setFailure(toFailure(result.error));
    }
  };

  const canProceed =
    !isBusy &&
    selected.size > 0 &&
    (!isAcknowledgementRequired || isAcknowledged);

  const renderOperation = (operation: HeldOperation): JSX.Element => {
    const isRefused = failure?.operationKey === operation.key;
    const needsPlacement =
      operation.type === 'create' && !operation.isPlacementSpecified;
    return (
      <li key={operation.key} className="list-group-item d-flex gap-2">
        <input
          type="checkbox"
          className="form-check-input flex-shrink-0"
          aria-label={operation.page?.path ?? operation.path ?? operation.key}
          checked={selected.has(operation.key)}
          disabled={isBusy}
          onChange={() => toggle(operation.key)}
        />
        <div className="d-flex flex-column gap-1 flex-grow-1">
          {operation.isAiSuggestion && (
            <div className="small">
              <span className="badge bg-warning text-dark me-1">
                {t('change_proposal_chat.ai_suggestion')}
              </span>
              <span className="text-muted">
                {t('change_proposal_chat.ai_suggestion_note')}
              </span>
            </div>
          )}
          <OperationRow operation={operation} />
          {needsPlacement && (
            <PlacementPicker
              draftId={draft.id}
              operation={operation}
              value={placements.get(operation.key)}
              disabled={isBusy}
              onChange={(parentPath) =>
                setPlacements(
                  new Map(placements).set(operation.key, parentPath),
                )
              }
            />
          )}
          {isRefused && (
            <div className="small d-flex flex-wrap align-items-center gap-2">
              <span className="text-danger">{t(failure.labelKey)}</span>
              <button
                type="button"
                className="btn btn-sm btn-outline-neutral-secondary text-body"
                disabled={isBusy}
                onClick={() => removeAndProceed(operation.key)}
              >
                {t('change_proposal_chat.held.remove_and_proceed')}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline-neutral-secondary text-body"
                disabled={isBusy}
                onClick={cancelDraft}
              >
                {t('change_proposal_chat.held.ask_ai_again')}
              </button>
            </div>
          )}
        </div>
      </li>
    );
  };

  return (
    <div className="card my-2">
      <div className="card-header">{t('change_proposal_chat.held.title')}</div>
      <div className="card-body d-flex flex-column gap-2">
        <p className="mb-0">{draft.summary}</p>
        <ul className="small mb-0">
          {draft.reasons.map((reason) => (
            <li key={reason}>{t(HOLD_REASON_LABEL_KEYS[reason])}</li>
          ))}
        </ul>
        <ul className="list-group">{draft.operations.map(renderOperation)}</ul>
        {isAcknowledgementRequired && (
          <div className="small d-flex flex-column gap-1">
            {reconfirmList != null && (
              <div className="text-warning">
                {t('change_proposal_chat.held.reconfirm_notice')}
              </div>
            )}
            {shownList.length > 0 && (
              <>
                <div>{t('change_proposal_chat.narrower_read.description')}</div>
                <ul className="mb-0">
                  {shownList.map((page) => (
                    <li key={page.pageId}>
                      <code className="text-break">{page.path}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="text-muted">
              {t('change_proposal_chat.new_conversation_note')}
            </div>
            <div className="form-check">
              <input
                id={acknowledgeId}
                type="checkbox"
                className="form-check-input"
                checked={isAcknowledged}
                disabled={isBusy}
                onChange={() => setIsAcknowledged((prev) => !prev)}
              />
              <label className="form-check-label" htmlFor={acknowledgeId}>
                {t('change_proposal_chat.narrower_read.acknowledge')}
              </label>
            </div>
          </div>
        )}
        {failure != null && failure.operationKey == null && (
          <div className="small text-danger">{t(failure.labelKey)}</div>
        )}
        <div className="d-flex flex-wrap gap-2">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={!canProceed}
            onClick={() => proceedWith(selected)}
          >
            {t('change_proposal_chat.held.proceed')}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline-neutral-secondary text-body"
            disabled={isBusy}
            onClick={cancelDraft}
          >
            {t('change_proposal_chat.held.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
};

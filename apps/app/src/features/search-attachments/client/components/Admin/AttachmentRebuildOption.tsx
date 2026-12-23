import { type JSX, useId } from 'react';
import { useTranslation } from 'next-i18next';
import { Progress } from 'reactstrap';

import type { AttachmentRebuildState } from '../../utils/attachment-rebuild-state';

type AttachmentRebuildOptionProps = {
  readonly includeAttachments: boolean;
  readonly onChange: (next: boolean) => void;
  readonly disabled: boolean;
  readonly state: AttachmentRebuildState;
};

const KEY = 'attachment_full_text_search.rebuild';

const RebuildStatus = ({
  state,
}: {
  state: AttachmentRebuildState;
}): JSX.Element | null => {
  const { t } = useTranslation('admin');

  const textId = useId();

  switch (state.phase) {
    case 'attachmentPhase':
    case 'completed': {
      const isCompleted = state.phase === 'completed';
      // The total is unknown until the first progress event arrives
      if (!isCompleted && state.totalCount === 0) {
        const preparing = t(`${KEY}.preparing_attachments`);
        return (
          <div className="mt-2">
            <p id={textId} className="mb-1">
              {preparing}
            </p>
            <Progress
              striped
              animated
              color="info"
              value={100}
              barAriaLabelledBy={textId}
              barAriaValueText={preparing}
            />
          </div>
        );
      }
      const processed = Math.min(state.count, state.totalCount);
      const values = { processed, total: state.totalCount };
      return (
        <div className="mt-2">
          <p id={textId} className="mb-1">
            {t(isCompleted ? `${KEY}.completed` : `${KEY}.progress`, values)}
          </p>
          {/* Nothing was indexable: a bar with max 0 has no meaningful width */}
          {state.totalCount > 0 && (
            <Progress
              striped={!isCompleted}
              animated={!isCompleted}
              color={isCompleted ? 'success' : 'info'}
              max={state.totalCount}
              value={processed}
              barAriaLabelledBy={textId}
            />
          )}
        </div>
      );
    }
    case 'failed':
      return <p className="mt-2 mb-0 text-danger">{t(`${KEY}.failed`)}</p>;
    case 'busyElsewhere':
      return (
        <p className="mt-2 mb-0 text-warning">{t(`${KEY}.in_progress`)}</p>
      );
    default:
      return null;
  }
};

export const AttachmentRebuildOption = ({
  includeAttachments,
  onChange,
  disabled,
  state,
}: AttachmentRebuildOptionProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const checkboxId = useId();

  return (
    <div className="mt-3">
      <div className="form-check">
        <input
          id={checkboxId}
          className="form-check-input"
          type="checkbox"
          checked={includeAttachments}
          disabled={disabled}
          onChange={() => onChange(!includeAttachments)}
        />
        <label className="form-check-label" htmlFor={checkboxId}>
          {t(`${KEY}.include_attachments`)}
        </label>
      </div>
      <p className="form-text text-muted mb-0">
        {t(`${KEY}.include_attachments_help`)}
      </p>
      <RebuildStatus state={state} />
    </div>
  );
};

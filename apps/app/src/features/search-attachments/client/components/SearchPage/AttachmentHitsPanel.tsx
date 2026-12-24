import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

import { ATTACHMENT_HITS_PER_PAGE } from '../../../interfaces/attachment-search';
import type { AttachmentHitsState, AttachmentMatch } from '../../interfaces';
import { summarizeAttachmentHits } from '../../utils/summarize-attachment-hits';
import { AttachmentHitItem } from './AttachmentHitItem';

type AttachmentHitsPanelProps = {
  readonly state: AttachmentHitsState;
  readonly pinned: AttachmentMatch | null;
};

export const AttachmentHitsPanel = (
  props: AttachmentHitsPanelProps,
): JSX.Element => {
  const { state, pinned } = props;
  const { t } = useTranslation();

  const { matches } = summarizeAttachmentHits(
    state.status === 'loaded' ? state.hits : [],
    { perPageLimit: ATTACHMENT_HITS_PER_PAGE, pinned },
  );

  return (
    <div className="px-3">
      {matches.length > 0 && (
        <ul className="list-unstyled d-flex flex-column gap-3 mb-0 py-3">
          {matches.map((match) => (
            <li key={match.attachmentId}>
              <AttachmentHitItem match={match} />
            </li>
          ))}
        </ul>
      )}
      {state.status === 'loading' && (
        <div className="d-flex align-items-center gap-2 py-3 text-body-secondary">
          <span
            className="spinner-border spinner-border-sm"
            aria-hidden="true"
          />
          <span>{t('search_result.attachment_search.loading')}</span>
        </div>
      )}
      {state.status === 'failed' && (
        <div className="d-flex align-items-center gap-2 py-3">
          <span
            className="material-symbols-outlined text-warning"
            aria-hidden="true"
          >
            warning
          </span>
          <span>{t('search_result.attachment_search.failed_reason')}</span>
          <button
            type="button"
            className="btn btn-sm btn-outline-neutral-secondary ms-auto text-nowrap"
            onClick={state.retry}
          >
            {t('search_result.attachment_search.retry')}
          </button>
        </div>
      )}
    </div>
  );
};

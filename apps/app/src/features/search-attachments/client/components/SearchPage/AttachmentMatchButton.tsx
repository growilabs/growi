import { type JSX, type MouseEvent, useCallback } from 'react';
import { useSetAtom } from 'jotai';
import { useTranslation } from 'next-i18next';

import type { IPageWithSearchMeta } from '~/interfaces/search';
import { useDeviceLargerThanLg } from '~/states/ui/device';

import { ATTACHMENT_HITS_PER_PAGE } from '../../../interfaces/attachment-search';
import { useAttachmentHits } from '../../hooks/use-attachment-hits';
import type { AttachmentHitsContext } from '../../interfaces';
import { attachmentHitsModalAtom } from '../../states/attachment-hits-modal';
import { attachmentPreviewFocusAtom } from '../../states/attachment-preview-focus';
import { attachmentMatchCountText } from '../../utils/attachment-match-count-text';
import { summarizeAttachmentHits } from '../../utils/summarize-attachment-hits';

import styles from './AttachmentMatchButton.module.scss';

type AttachmentMatchButtonProps = {
  readonly page: IPageWithSearchMeta;
  readonly context: AttachmentHitsContext;
};

export const AttachmentMatchButton = (
  props: AttachmentMatchButtonProps,
): JSX.Element | null => {
  const { page, context } = props;
  const pageId = page.data._id;

  const { t } = useTranslation();
  const [isDeviceLargerThanLg] = useDeviceLargerThanLg();
  const setPreviewFocus = useSetAtom(attachmentPreviewFocusAtom);
  const setHitsModal = useSetAtom(attachmentHitsModalAtom);
  const state = useAttachmentHits(context, pageId);

  const openMatches = useCallback(() => {
    if (isDeviceLargerThanLg) {
      // The click bubbles to the row, which selects the page.
      setPreviewFocus({ pageId, tab: 'attachments', pinned: null });
    } else {
      setHitsModal({ page, pinned: null });
    }
  }, [isDeviceLargerThanLg, page, pageId, setHitsModal, setPreviewFocus]);

  const failedRetry = state.status === 'failed' ? state.retry : null;
  const retryHandler = useCallback(
    (event: MouseEvent) => {
      // Retrying must not select the row.
      event.stopPropagation();
      failedRetry?.();
    },
    [failedRetry],
  );

  if (state.status === 'loading') {
    return (
      <button
        type="button"
        className="btn btn-sm btn-outline-neutral-secondary d-inline-flex align-items-center py-2 lh-1 text-nowrap"
        disabled
        aria-label={t('search_result.attachment_search.loading')}
      >
        <span
          className="material-symbols-outlined fs-6 me-1"
          aria-hidden="true"
        >
          attach_file
        </span>
        <span className="spinner-border spinner-border-sm" aria-hidden="true" />
      </button>
    );
  }

  if (state.status === 'failed') {
    return (
      <button
        type="button"
        className="btn btn-sm btn-outline-warning d-inline-flex align-items-center py-2 lh-1 text-nowrap"
        onClick={retryHandler}
      >
        <span
          className="material-symbols-outlined fs-6 me-1"
          aria-hidden="true"
        >
          warning
        </span>
        {t('search_result.attachment_search.retry')}
      </button>
    );
  }

  if (state.status === 'unavailable') {
    return null;
  }

  const summary = summarizeAttachmentHits(state.hits, {
    perPageLimit: ATTACHMENT_HITS_PER_PAGE,
  });
  if (summary.count === 0) {
    return null;
  }

  const countText = attachmentMatchCountText(summary, t);
  const names = summary.matches.map((m) => m.best.originalName).join(', ');
  const description = t('search_result.attachment_search.match_with_names', {
    countText,
    names,
  });

  return (
    <button
      type="button"
      className="btn btn-sm btn-outline-neutral-secondary d-inline-flex align-items-center py-2 lh-1 text-nowrap"
      title={description}
      aria-label={description}
      onClick={openMatches}
    >
      <span className={`d-inline-flex align-items-center ${styles.marker}`}>
        <span
          className="material-symbols-outlined fs-6 me-1"
          aria-hidden="true"
        >
          attach_file
        </span>
        <strong>{countText}</strong>
      </span>
    </button>
  );
};

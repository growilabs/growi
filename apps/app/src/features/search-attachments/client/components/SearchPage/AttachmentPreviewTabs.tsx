import { type JSX, type ReactNode, useCallback, useId } from 'react';
import { useAtom } from 'jotai';
import { useTranslation } from 'next-i18next';

import type { IPageWithSearchMeta } from '~/interfaces/search';

import { ATTACHMENT_HITS_PER_PAGE } from '../../../interfaces/attachment-search';
import { useAttachmentHits } from '../../hooks/use-attachment-hits';
import type { AttachmentHitsContext } from '../../interfaces';
import {
  type AttachmentPreviewFocus,
  attachmentPreviewFocusAtom,
} from '../../states/attachment-preview-focus';
import { attachmentMatchCountText } from '../../utils/attachment-match-count-text';
import { summarizeAttachmentHits } from '../../utils/summarize-attachment-hits';
import { AttachmentHitsPanel } from './AttachmentHitsPanel';
import { AttachmentMatchCountBadge } from './AttachmentMatchCountBadge';

import styles from './AttachmentPreviewTabs.module.scss';

type PreviewTab = AttachmentPreviewFocus['tab'];

// Without it the nested flex wrappers grow to the body's content height, so the
// body container (the element that scrolls) would stop scrolling.
const SHRINKABLE = { minHeight: 0 } as const;
const HIDDEN_BODY = { ...SHRINKABLE, visibility: 'hidden' } as const;
// Every tab takes the width of the widest one. The minimum keeps the body tab
// as wide with the attachments tab as without it.
const EQUAL_WIDTH_TABS = {
  gridAutoFlow: 'column',
  gridAutoColumns: 'minmax(14rem, 1fr)',
} as const;

type AttachmentPreviewTabsProps = {
  readonly page: IPageWithSearchMeta;
  readonly body: ReactNode;
  readonly context: AttachmentHitsContext;
  readonly defaultTab: PreviewTab;
};

export const AttachmentPreviewTabs = (
  props: AttachmentPreviewTabsProps,
): JSX.Element => {
  const { page, body, context, defaultTab } = props;
  const pageId = page.data._id;

  const { t } = useTranslation();
  const idPrefix = useId();
  const state = useAttachmentHits(context, pageId);
  const [focus, setFocus] = useAtom(attachmentPreviewFocusAtom);

  // A request for another page is stale and is ignored.
  const ownFocus = focus?.pageId === pageId ? focus : null;
  const pinned = ownFocus?.pinned ?? null;
  const requestedTab = ownFocus?.tab ?? defaultTab;

  const summary = summarizeAttachmentHits(
    state.status === 'loaded' ? state.hits : [],
    { perPageLimit: ATTACHMENT_HITS_PER_PAGE, pinned },
  );
  const isLoading = state.status === 'loading';
  // A pinned match is counted even when the hits themselves are unavailable.
  const hasAttachmentsTab = state.status !== 'unavailable' || summary.count > 0;
  const hasNoMatches = state.status === 'loaded' && summary.count === 0;
  const isAttachmentsTabDisabled = isLoading || hasNoMatches;
  const openTab: PreviewTab =
    requestedTab === 'attachments' && hasAttachmentsTab && !hasNoMatches
      ? 'attachments'
      : 'body';

  const selectTab = useCallback(
    (tab: PreviewTab) => {
      setFocus({ pageId, tab, pinned });
    },
    [pageId, pinned, setFocus],
  );

  const tabId = (tab: PreviewTab) => `${idPrefix}-tab-${tab}`;
  const panelId = (tab: PreviewTab) => `${idPrefix}-panel-${tab}`;
  const isAttachmentsOpen = openTab === 'attachments';
  const tabCount = hasAttachmentsTab ? 2 : 1;

  const attachmentsTabLabel = (() => {
    switch (state.status) {
      case 'loading':
        return (
          <>
            {t('search_result.attachment_search.tab_title')}
            <span
              className="spinner-border spinner-border-sm ms-2"
              aria-hidden="true"
            />
          </>
        );
      case 'failed':
        return (
          <>
            <span
              className="material-symbols-outlined fs-6 align-middle text-warning me-1"
              aria-hidden="true"
            >
              warning
            </span>
            {t('search_result.attachment_search.tab_title')}
          </>
        );
      default:
        return (
          <>
            {t('search_result.attachment_search.tab_title')}
            <AttachmentMatchCountBadge
              countText={attachmentMatchCountText(summary, t)}
              isMuted={hasNoMatches}
            />
          </>
        );
    }
  })();
  const attachmentsTabAriaLabel =
    state.status === 'loading'
      ? t('search_result.attachment_search.loading')
      : state.status === 'failed'
        ? t('search_result.attachment_search.tab_failed')
        : undefined;

  return (
    <div className="flex-expand-vert" style={SHRINKABLE}>
      {/* mt-2 adds to the page title's pb-2 for 16px between them */}
      <div
        className={`d-flex flex-column align-items-start flex-shrink-0 mt-2 ${styles.tabs}`}
      >
        {/* Sized to the tabs, so the underline's width is one tab's */}
        <div>
          <div className="nav d-grid" role="tablist" style={EQUAL_WIDTH_TABS}>
            <button
              type="button"
              role="tab"
              id={tabId('body')}
              aria-controls={panelId('body')}
              aria-selected={!isAttachmentsOpen}
              className={`nav-link ${isAttachmentsOpen ? '' : 'active'}`}
              onClick={() => selectTab('body')}
            >
              {t('search_result.attachment_search.body_tab')}
            </button>
            {hasAttachmentsTab && (
              <button
                type="button"
                role="tab"
                id={tabId('attachments')}
                aria-controls={
                  isAttachmentsOpen ? panelId('attachments') : undefined
                }
                aria-selected={isAttachmentsOpen}
                aria-disabled={isAttachmentsTabDisabled}
                aria-label={attachmentsTabAriaLabel}
                title={attachmentsTabAriaLabel}
                className={`nav-link ${isAttachmentsOpen ? 'active' : ''} ${isAttachmentsTabDisabled && !isAttachmentsOpen ? 'disabled' : ''}`}
                onClick={
                  isAttachmentsTabDisabled
                    ? undefined
                    : () => selectTab('attachments')
                }
              >
                {attachmentsTabLabel}
              </button>
            )}
          </div>
          <hr
            className={`my-0 ${styles.slider}`}
            style={{
              width: `${100 / tabCount}%`,
              transform: `translateX(${isAttachmentsOpen ? 100 : 0}%)`,
            }}
          />
        </div>
        <hr className="my-0 border-top-0 border-bottom align-self-stretch" />
      </div>
      <div
        className="flex-expand-vert position-relative mt-4"
        style={SHRINKABLE}
      >
        {/* Hidden with visibility, not display: see design.md "AttachmentPreviewTabs / AttachmentHitsPanel" */}
        <div
          role="tabpanel"
          id={panelId('body')}
          aria-labelledby={tabId('body')}
          className="flex-expand-vert"
          style={isAttachmentsOpen ? HIDDEN_BODY : SHRINKABLE}
        >
          {body}
        </div>
        {isAttachmentsOpen && (
          <div
            role="tabpanel"
            id={panelId('attachments')}
            aria-labelledby={tabId('attachments')}
            className="position-absolute top-0 start-0 w-100 h-100 overflow-y-auto"
          >
            <AttachmentHitsPanel state={state} pinned={pinned} />
          </div>
        )}
      </div>
    </div>
  );
};

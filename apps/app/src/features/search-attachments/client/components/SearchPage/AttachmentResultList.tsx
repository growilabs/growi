import {
  type JSX,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useAtom, useSetAtom } from 'jotai';

import type { IPageWithSearchMeta } from '~/interfaces/search';
import { useDeviceLargerThanLg } from '~/states/ui/device';

import type { AttachmentMatch } from '../../interfaces';
import { attachmentHitsModalAtom } from '../../states/attachment-hits-modal';
import {
  type AttachmentPreviewFocus,
  attachmentPreviewFocusAtom,
} from '../../states/attachment-preview-focus';
import {
  type AttachmentRow,
  toAttachmentRows,
} from '../../utils/to-attachment-rows';
import { AttachmentResultRow } from './AttachmentResultRow';

// The rows' CSS min-height (`.list-group-item` in
// packages/ui/scss/molecules/_page_list.scss, applied under SearchPageBase's
// `.page-list`), so an estimate never undershoots. Rendered rows are
// re-measured; this only affects rows not rendered yet.
const ESTIMATED_ROW_HEIGHT = 136;
const OVERSCAN_ROW_COUNT = 5;

const estimateRowSize = (): number => ESTIMATED_ROW_HEIGHT;

const rowKey = (row: AttachmentRow): string =>
  `${row.page.data._id}:${row.attachmentId}`;

const toMatch = (row: AttachmentRow): AttachmentMatch => ({
  attachmentId: row.attachmentId,
  pageId: row.pageId,
  best: row.best,
});

// The pinned attachment's row when the focus is on the selected page,
// otherwise the selected page's first row.
const findHighlightedRowKey = (
  rows: readonly AttachmentRow[],
  selectedPageId: string | undefined,
  focus: AttachmentPreviewFocus | null,
): string | undefined => {
  if (selectedPageId == null) {
    return undefined;
  }
  const pinned = focus?.pageId === selectedPageId ? focus.pinned : null;
  const highlighted = rows.find(
    (row) =>
      row.page.data._id === selectedPageId &&
      (pinned == null || row.attachmentId === pinned.attachmentId),
  );
  return highlighted != null ? rowKey(highlighted) : undefined;
};

type AttachmentResultListProps = {
  readonly pages: IPageWithSearchMeta[];
  // The element that scrolls the list. No rows are rendered while it is null.
  readonly scrollElement: HTMLElement | null;
  readonly selectedPageId: string | undefined;
  readonly onPageSelected: (page: IPageWithSearchMeta) => void;
  readonly hasLoadedAll: boolean;
};

export const AttachmentResultList = (
  props: AttachmentResultListProps,
): JSX.Element => {
  const { pages, scrollElement, selectedPageId, onPageSelected, hasLoadedAll } =
    props;

  const [isDeviceLargerThanLg] = useDeviceLargerThanLg();
  const [previewFocus, setPreviewFocus] = useAtom(attachmentPreviewFocusAtom);
  const setHitsModal = useSetAtom(attachmentHitsModalAtom);

  const rows = useMemo(() => toAttachmentRows(pages), [pages]);

  const highlightedRowKey = isDeviceLargerThanLg
    ? findHighlightedRowKey(rows, selectedPageId, previewFocus)
    : undefined;

  const selectRow = useCallback(
    (row: AttachmentRow) => {
      const pinned = toMatch(row);
      if (isDeviceLargerThanLg) {
        onPageSelected(row.page);
        setPreviewFocus({
          pageId: row.page.data._id,
          tab: 'attachments',
          pinned,
        });
        return;
      }
      setHitsModal({ page: row.page, pinned });
    },
    [isDeviceLargerThanLg, onPageSelected, setHitsModal, setPreviewFocus],
  );

  // Where the list starts inside the scroll element (below the result
  // header), re-measured after every render as SearchResultList does.
  const listContainerRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    setScrollMargin(listContainerRef.current?.offsetTop ?? 0);
  });

  const getScrollElement = useCallback(() => scrollElement, [scrollElement]);
  const getItemKey = useCallback(
    (index: number) => rowKey(rows[index]),
    [rows],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize: estimateRowSize,
    overscan: OVERSCAN_ROW_COUNT,
    getItemKey,
    scrollMargin,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const renderedRangeOffset =
    virtualItems.length > 0 ? virtualItems[0].start - scrollMargin : 0;
  const listSize = hasLoadedAll ? rows.length : -1;

  return (
    <div
      ref={listContainerRef}
      className="position-relative"
      style={{ height: `${virtualizer.getTotalSize()}px` }}
    >
      <ul
        data-testid="attachment-result-list"
        className="page-list-ul list-group list-group-flush position-absolute top-0 start-0 w-100"
        style={{ transform: `translateY(${renderedRangeOffset}px)` }}
      >
        {virtualItems.map((virtualItem) => {
          const row = rows[virtualItem.index];
          return (
            <AttachmentResultRow
              key={virtualItem.key}
              row={row}
              isSelected={virtualItem.key === highlightedRowKey}
              listItemRef={virtualizer.measureElement}
              listItemIndex={virtualItem.index}
              listSize={listSize}
              onSelect={selectRow}
            />
          );
        })}
      </ul>
    </div>
  );
};

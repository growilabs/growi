import {
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type Ref,
} from 'react';
import Link from 'next/link';
import { DevidedPagePath } from '@growi/core/dist/models';
import { pathUtils } from '@growi/core/dist/utils';
import { useTranslation } from 'next-i18next';
import prettyBytes from 'pretty-bytes';
import Clamp from 'react-multiline-clamp';

import { PagePathHierarchicalLink } from '~/components/Common/PagePathHierarchicalLink';
import { LinkedPagePath } from '~/models/linked-page-path';

import { fileFormatIcon } from '../../utils/file-format-icon';
import { formatAttachmentHitLocation } from '../../utils/format-attachment-hit-location';
import type { AttachmentRow } from '../../utils/to-attachment-rows';
import { FileNameWithExtension } from './FileNameWithExtension';
import { SnippetSegments } from './SnippetSegments';

const { returnPathForURL } = pathUtils;

type AttachmentResultRowProps = {
  readonly row: AttachmentRow;
  readonly isSelected: boolean;
  readonly listItemRef?: Ref<HTMLLIElement>;
  readonly listItemIndex: number;
  // -1 while more rows can load (WAI-ARIA)
  readonly listSize: number;
  readonly onSelect: (row: AttachmentRow) => void;
};

// The links open their own targets; the row must not be selected as well.
const stopPropagation = (event: MouseEvent): void => {
  event.stopPropagation();
};

const AttachmentResultRowSubstance = (
  props: AttachmentResultRowProps,
): JSX.Element => {
  const { row, isSelected, listItemRef, listItemIndex, listSize, onSelect } =
    props;
  const { best, page } = row;
  const { _id: pageId, path } = page.data;
  const { t } = useTranslation();

  const location = formatAttachmentHitLocation(best.fileFormat, best.label);
  const dividedPath = new DevidedPagePath(path, false);

  const keyDownHandler = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (
      event.target === event.currentTarget &&
      (event.key === 'Enter' || event.key === ' ')
    ) {
      event.preventDefault();
      onSelect(row);
    }
  };

  return (
    <li
      ref={listItemRef}
      data-index={listItemIndex}
      aria-posinset={listItemIndex + 1}
      aria-setsize={listSize}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: cannot use <button> here because the row contains links */}
      <div
        role="button"
        tabIndex={0}
        aria-label={t('search_result.attachment_search.row_aria_label', {
          fileName: best.originalName,
          pagePath: path,
        })}
        className={`list-group-item list-group-item-action d-flex align-items-start gap-2 px-3 py-2 text-start w-100 ${isSelected ? 'active' : ''}`}
        onClick={() => onSelect(row)}
        onKeyDown={keyDownHandler}
      >
        <span className="material-symbols-outlined fs-4" aria-hidden="true">
          {fileFormatIcon(best.fileFormat)}
        </span>
        <div className="flex-grow-1" style={{ minWidth: 0 }}>
          <div className="d-flex align-items-baseline gap-2">
            <a
              href={`/attachment/${best.attachmentId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="fw-bold d-flex"
              style={{ minWidth: 0 }}
              onClick={stopPropagation}
            >
              <FileNameWithExtension originalName={best.originalName} />
            </a>
            {location != null && (
              <span className="text-body-secondary small flex-shrink-0">
                {t(location.key, location.values)}
              </span>
            )}
            <span className="text-body-secondary small flex-shrink-0">
              {prettyBytes(best.fileSize)}
            </span>
          </div>
          <div className="small text-body-secondary py-1">
            <Clamp lines={2}>
              <div>
                {best.snippets.length > 0 ? (
                  <SnippetSegments segments={best.snippets} />
                ) : (
                  t('search_result.attachment_search.filename_only_match')
                )}
              </div>
            </Clamp>
          </div>
          <div className="small text-break">
            <span className="text-body-secondary me-1">
              {t('search_result.attachment_search.attached_to')}
            </span>
            {/* Covers every segment link that PagePathHierarchicalLink renders. Keyboard activation of a link arrives here as a click. */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops link clicks from reaching the row */}
            {/* biome-ignore lint/a11y/noStaticElementInteractions: same */}
            <span onClick={stopPropagation}>
              <PagePathHierarchicalLink
                linkedPagePath={new LinkedPagePath(dividedPath.former)}
              />
              <Link
                href={returnPathForURL(path, pageId)}
                prefetch={false}
                className="fw-bold ms-1"
              >
                {new LinkedPagePath(dividedPath.latter).pathName}
              </Link>
            </span>
          </div>
        </div>
      </div>
    </li>
  );
};

export const AttachmentResultRow = memo(AttachmentResultRowSubstance);

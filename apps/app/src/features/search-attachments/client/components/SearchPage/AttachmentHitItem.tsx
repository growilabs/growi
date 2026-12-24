import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';
import prettyBytes from 'pretty-bytes';

import type { AttachmentMatch } from '../../interfaces';
import { fileFormatIcon } from '../../utils/file-format-icon';
import { formatAttachmentHitLocation } from '../../utils/format-attachment-hit-location';
import { FileNameWithExtension } from './FileNameWithExtension';
import { SnippetSegments } from './SnippetSegments';

type AttachmentHitItemProps = {
  readonly match: AttachmentMatch;
};

export const AttachmentHitItem = (
  props: AttachmentHitItemProps,
): JSX.Element => {
  const { best } = props.match;
  const { t } = useTranslation();

  const location = formatAttachmentHitLocation(best.fileFormat, best.label);

  return (
    <div className="d-flex flex-column gap-2 border rounded-3 px-3 py-3">
      <div className="d-flex align-items-center gap-2">
        <span className="material-symbols-outlined fs-5" aria-hidden="true">
          {fileFormatIcon(best.fileFormat)}
        </span>
        <div
          className="d-flex align-items-center gap-2 flex-grow-1"
          style={{ minWidth: 0 }}
        >
          <span className="fw-bold d-flex" style={{ minWidth: 0 }}>
            <FileNameWithExtension originalName={best.originalName} />
          </span>
          {location != null && (
            <span className="text-body-secondary small flex-shrink-0">
              {t(location.key, location.values)}
            </span>
          )}
          <span className="text-body-secondary small flex-shrink-0">
            {prettyBytes(best.fileSize)}
          </span>
          <a
            href={`/attachment/${best.attachmentId}`}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm btn-outline-neutral-secondary d-inline-flex align-items-center gap-1 ms-auto flex-shrink-0 text-nowrap"
          >
            {t('search_result.attachment_search.open')}
            <span className="material-symbols-outlined fs-6" aria-hidden="true">
              open_in_new
            </span>
          </a>
        </div>
      </div>
      {best.snippets.length > 0 ? (
        <div>
          <SnippetSegments segments={best.snippets} />
        </div>
      ) : (
        <div className="text-body-secondary">
          {t('search_result.attachment_search.filename_only_match')}
        </div>
      )}
    </div>
  );
};

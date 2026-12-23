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
    <div className="d-flex align-items-start gap-2 py-2">
      <span className="material-symbols-outlined fs-4" aria-hidden="true">
        {fileFormatIcon(best.fileFormat)}
      </span>
      <div className="flex-grow-1" style={{ minWidth: 0 }}>
        <div className="d-flex align-items-baseline gap-2">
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
            className="ms-auto flex-shrink-0 small"
          >
            {t('search_result.attachment_search.open')}
          </a>
        </div>
        <div className="small text-body-secondary">
          {best.snippets.length > 0 ? (
            <SnippetSegments segments={best.snippets} />
          ) : (
            t('search_result.attachment_search.filename_only_match')
          )}
        </div>
      </div>
    </div>
  );
};

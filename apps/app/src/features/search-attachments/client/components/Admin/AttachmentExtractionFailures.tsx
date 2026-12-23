import { type JSX, useCallback, useState } from 'react';
import Link from 'next/link';
import { LoadingSpinner } from '@growi/ui/dist/components';
import { format } from 'date-fns/format';
import { useTranslation } from 'next-i18next';
import prettyBytes from 'pretty-bytes';

import type { ExtractionFailureEntry } from '../../../interfaces/attachment-search';
import { useSWRxAttachmentExtractionFailures } from '../../hooks/use-swrx-attachment-extraction-failures';

const K = 'attachment_full_text_search';

const FAILURES_LIMIT = 20;

const FailureRow = ({
  entry,
}: {
  readonly entry: ExtractionFailureEntry;
}): JSX.Element => {
  const { t } = useTranslation('admin');
  // `occurredAt` is typed Date but arrives as an ISO string over JSON
  const occurredAt = new Date(entry.occurredAt);

  return (
    <tr>
      <td className="text-nowrap">
        <time dateTime={occurredAt.toISOString()}>
          {format(occurredAt, 'yyyy/MM/dd HH:mm:ss')}
        </time>
      </td>
      <td>
        <div>{entry.fileName}</div>
        <div className="small text-muted">
          {t(`${K}.failures.attachment_id`, { id: entry.attachmentId })}
        </div>
      </td>
      <td>{entry.fileFormat}</td>
      <td className="text-nowrap">{prettyBytes(entry.fileSize)}</td>
      <td>
        <div>{t(`${K}.failure_reason.${entry.reasonCode}`)}</div>
        {entry.message != null && (
          <div className="small text-muted">{entry.message}</div>
        )}
      </td>
      <td>
        {entry.pageId != null && (
          <Link href={`/${entry.pageId}`}>{t(`${K}.failures.page_link`)}</Link>
        )}
      </td>
    </tr>
  );
};

export const AttachmentExtractionFailures = (): JSX.Element => {
  const { t } = useTranslation('admin');
  const { data, error, mutate } =
    useSWRxAttachmentExtractionFailures(FAILURES_LIMIT);
  const [isRefreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await mutate();
    } finally {
      setRefreshing(false);
    }
  }, [mutate]);

  const header = (
    <>
      <h4 className="admin-setting-header">{t(`${K}.failures.title`)}</h4>
      <div className="d-flex align-items-center gap-3 mb-3">
        {data != null && (
          <span>{t(`${K}.failures.total`, { total: data.total })}</span>
        )}
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary"
          disabled={isRefreshing}
          onClick={refresh}
        >
          {t(`${K}.failures.refresh`)}
        </button>
      </div>
      {error != null && (
        // `error` is an apiv3 ErrorV3 array, not an Error, so its message is not shown
        <div className="alert alert-danger">
          {t(`${K}.failures.load_failed`)}
        </div>
      )}
    </>
  );

  return (
    <>
      {header}
      {data == null && error == null && (
        <div className="text-muted text-center">
          <LoadingSpinner className="me-1 fs-3" />
        </div>
      )}
      {data != null &&
        (data.items.length === 0 ? (
          <p className="text-muted">{t(`${K}.failures.empty`)}</p>
        ) : (
          <div className="table-responsive">
            <table className="table table-bordered table-default">
              <thead>
                <tr>
                  <th>{t(`${K}.failures.occurred_at`)}</th>
                  <th>{t(`${K}.failures.file_name`)}</th>
                  <th>{t(`${K}.failures.file_format`)}</th>
                  <th>{t(`${K}.failures.file_size`)}</th>
                  <th>{t(`${K}.failures.reason`)}</th>
                  <th>{t(`${K}.failures.page_link`)}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((entry) => (
                  <FailureRow
                    key={`${entry.attachmentId}-${String(entry.occurredAt)}`}
                    entry={entry}
                  />
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </>
  );
};

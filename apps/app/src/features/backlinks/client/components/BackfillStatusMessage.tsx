import type { JSX } from 'react';
import { format } from 'date-fns/format';
import { useTranslation } from 'next-i18next';

import {
  BACKFILL_RETRY_DELAYS_MS,
  type BacklinksBackfillState,
} from '../../interfaces/page-link-backfill';
import type { BackfillAdminViewKind } from '../utils/backfill-admin-view';
import { toBackfillProgressDisplay } from '../utils/backfill-progress';

type Props = {
  readonly kind: BackfillAdminViewKind;
  readonly state: BacklinksBackfillState;
};

const formatDate = (iso: string | null): string =>
  iso == null ? '-' : format(new Date(iso), 'yyyy-MM-dd HH:mm');

// The error is rendered as its own text, not interpolated, so i18next does not HTML-escape it.
const LastError = ({ error }: { error: string | null }): JSX.Element => {
  const { t } = useTranslation('admin');
  return (
    <p className="text-danger mb-1">
      {t('admin:backlinks_backfill.failed')}{' '}
      <code>{error ?? t('admin:backlinks_backfill.unknown_error')}</code>
    </p>
  );
};

export const BackfillStatusMessage = ({ kind, state }: Props): JSX.Element => {
  const { t } = useTranslation('admin');

  const message = (() => {
    switch (kind) {
      case 'notStarted':
        return <p>{t('admin:backlinks_backfill.not_started')}</p>;
      case 'running':
        return (
          <p>
            {state.runTotal == null
              ? t('admin:backlinks_backfill.waiting')
              : t('admin:backlinks_backfill.running')}
          </p>
        );
      case 'stopping':
        return <p>{t('admin:backlinks_backfill.stopping')}</p>;
      case 'failedRetryDue':
        return (
          <>
            <LastError error={state.lastError} />
            <p>
              {t('admin:backlinks_backfill.retry_at', {
                retryAt: formatDate(state.retryAt),
                attempt: state.failedAttempts,
                max: BACKFILL_RETRY_DELAYS_MS.length,
              })}
            </p>
          </>
        );
      case 'failed':
        return (
          <>
            <LastError error={state.lastError} />
            <p>{t('admin:backlinks_backfill.failed_no_retry')}</p>
          </>
        );
      case 'stopped': {
        const { processed, runTotal } = toBackfillProgressDisplay(state);
        return (
          <p>
            {t('admin:backlinks_backfill.stopped', {
              processed,
              total: runTotal,
            })}
          </p>
        );
      }
      case 'partial':
        return (
          <>
            <p className="mb-2">{t('admin:backlinks_backfill.partial')}</p>
            <dl className="mb-0">
              <div className="d-flex gap-2">
                <dt className="fw-normal">
                  {t('admin:backlinks_backfill.built')}
                </dt>
                <dd className="fw-bold mb-1">
                  {t('admin:backlinks_backfill.built_pages', {
                    coveredSince: formatDate(state.coveredSince),
                  })}
                </dd>
              </div>
              {state.notIncludedCount != null && (
                <div className="d-flex gap-2">
                  <dt className="fw-normal">
                    {t('admin:backlinks_backfill.not_built')}
                  </dt>
                  <dd className="fw-bold mb-1">
                    {t('admin:backlinks_backfill.not_built_pages', {
                      pages: state.notIncludedCount,
                    })}
                  </dd>
                </div>
              )}
            </dl>
          </>
        );
      case 'allButSkipped':
        return (
          <p>
            {t('admin:backlinks_backfill.completed', {
              completedAt: formatDate(state.completedAt),
            })}
          </p>
        );
      case 'all':
        return (
          <p className="text-success">
            {t('admin:backlinks_backfill.all', {
              completedAt: formatDate(state.completedAt),
            })}
          </p>
        );
    }
  })();

  return <div data-testid="backfill-status">{message}</div>;
};

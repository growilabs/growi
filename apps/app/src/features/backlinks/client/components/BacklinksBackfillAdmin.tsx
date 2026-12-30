import type { JSX } from 'react';
import { LoadingSpinner } from '@growi/ui/dist/components';
import { useTranslation } from 'next-i18next';

import { useBackfillActions } from '../hooks/use-backfill-actions';
import { useBackfillProgressSocket } from '../hooks/use-backfill-progress-socket';
import { useSWRxBacklinksBackfillState } from '../stores/backlinks-backfill';
import { toBackfillAdminView } from '../utils/backfill-admin-view';
import { BackfillProgress } from './BackfillProgress';
import { BackfillScopeForm } from './BackfillScopeForm';
import { BackfillSkippedPagesForm } from './BackfillSkippedPagesForm';
import { BackfillStatusMessage } from './BackfillStatusMessage';

/** The admin settings section that starts, follows, stops and resumes the backlinks backfill. */
export const BacklinksBackfillAdmin = (): JSX.Element => {
  const { t } = useTranslation('admin');
  const { data: state, error, mutate } = useSWRxBacklinksBackfillState();
  useBackfillProgressSocket(mutate);
  const { start, stop, resume, isSubmitting } = useBackfillActions(mutate);

  // SWR keeps the last state when a re-read fails, so a failed poll does not hide the run.
  if (state == null) {
    return error != null ? (
      <p className="text-danger">
        {t('admin:backlinks_backfill.failed_to_fetch')}
      </p>
    ) : (
      <LoadingSpinner />
    );
  }

  const { kind, controls, skippedRun, notIndexedPages, showsProgress } =
    toBackfillAdminView(state);

  return (
    <>
      <p className="card custom-card">
        {t('admin:backlinks_backfill.description')}
      </p>
      <BackfillStatusMessage kind={kind} state={state} />
      {notIndexedPages != null && (
        <p data-testid="backfill-not-indexed">
          {t('admin:backlinks_backfill.not_indexed', {
            pages: notIndexedPages,
          })}
        </p>
      )}
      {showsProgress && <BackfillProgress state={state} />}
      {(controls.stop || controls.resume) && (
        <div className="d-flex gap-2 my-3">
          {controls.stop && (
            <button
              type="button"
              className="btn btn-outline-danger"
              disabled={isSubmitting}
              onClick={stop}
            >
              {t('admin:backlinks_backfill.stop')}
            </button>
          )}
          {controls.resume && (
            <button
              type="button"
              className="btn btn-outline-primary"
              disabled={isSubmitting}
              onClick={resume}
            >
              {t('admin:backlinks_backfill.resume')}
            </button>
          )}
        </div>
      )}
      {controls.start !== 'none' && (
        <BackfillScopeForm
          disabled={controls.start === 'disabled' || isSubmitting}
          onStart={start}
        />
      )}
      {skippedRun.kind !== 'none' && (
        <BackfillSkippedPagesForm
          control={skippedRun}
          disabled={isSubmitting}
          onStart={start}
        />
      )}
    </>
  );
};

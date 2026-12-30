import type { FormEvent, JSX } from 'react';
import { useId, useState } from 'react';
import { useTranslation } from 'next-i18next';

import type { BacklinksBackfillStartRequest } from '../../interfaces/backfill-start-request';
import {
  BackfillScopeKind,
  OVER_CAP_PAGES_PER_RUN,
} from '../../interfaces/page-link-backfill';
import type { SkippedRunControl } from '../utils/backfill-admin-view';

type Props = {
  readonly control: Exclude<SkippedRunControl, { kind: 'none' }>;
  readonly disabled: boolean;
  readonly onStart: (request: BacklinksBackfillStartRequest) => Promise<void>;
};

export const BackfillSkippedPagesForm = ({
  control,
  disabled,
  onStart,
}: Props): JSX.Element => {
  const { t } = useTranslation('admin');
  const id = useId();
  const [ticked, setTicked] = useState(false);

  // A box ticked while the opt-in was offered must not count once it is gone.
  const offersIgnoreSizeCap =
    control.kind === 'start' && control.offersIgnoreSizeCap;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    await onStart({
      kind: BackfillScopeKind.SKIPPED,
      ignoreSizeCap: offersIgnoreSizeCap && ticked,
    });
  };

  return (
    <form className="my-3" onSubmit={onSubmit}>
      <fieldset disabled={disabled}>
        {offersIgnoreSizeCap && (
          <div className="form-check mb-2">
            <input
              className="form-check-input"
              type="checkbox"
              id={`${id}-ignore-size-cap`}
              aria-describedby={`${id}-ignore-size-cap-hint`}
              checked={ticked}
              onChange={(e) => setTicked(e.target.checked)}
            />
            <label
              className="form-check-label"
              htmlFor={`${id}-ignore-size-cap`}
            >
              {t('admin:backlinks_backfill.ignore_size_cap', {
                max: OVER_CAP_PAGES_PER_RUN,
              })}
            </label>
            <div className="form-text" id={`${id}-ignore-size-cap-hint`}>
              {t('admin:backlinks_backfill.ignore_size_cap_hint')}
            </div>
          </div>
        )}
        <button type="submit" className="btn btn-outline-primary">
          {control.kind === 'clear'
            ? t('admin:backlinks_backfill.clear_skipped')
            : t('admin:backlinks_backfill.start_skipped')}
        </button>
      </fieldset>
    </form>
  );
};

import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

import type { DecisionFailure } from '../../stores/use-proposal-decision';
import { StatePanel } from '../StatePanel';

type Refusal = Extract<DecisionFailure, { type: 'refused' }>;

// Listed in i18next.config.ts, because the keys are looked up at runtime.
const TITLE_KEYS = {
  decision: 'change_proposal_viewer.decision.failure.title.decision',
  'per-page-notifications':
    'change_proposal_viewer.decision.failure.title.per_page_notifications',
} as const satisfies Record<Refusal['action'], string>;

const REASON_KEYS = {
  'not-found': 'change_proposal_viewer.decision.failure.reason.not_found',
  'not-open': 'change_proposal_viewer.decision.failure.reason.not_open',
  'not-allowed': 'change_proposal_viewer.decision.failure.reason.not_allowed',
  unknown: 'change_proposal_viewer.decision.failure.reason.unknown',
} as const satisfies Record<Refusal['reason'], string>;

export const DecisionFailureMessage = ({
  failure,
}: {
  readonly failure: DecisionFailure;
}): JSX.Element => {
  const { t } = useTranslation();
  return (
    <StatePanel icon="error" variant="error" role="alert">
      {failure.type === 'no-response' ? (
        t('change_proposal_viewer.decision.failure.no_response')
      ) : (
        <>
          <div>{t(TITLE_KEYS[failure.action])}</div>
          <div>{t(REASON_KEYS[failure.reason])}</div>
        </>
      )}
    </StatePanel>
  );
};

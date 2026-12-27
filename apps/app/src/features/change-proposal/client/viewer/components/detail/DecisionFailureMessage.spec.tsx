// @vitest-environment happy-dom

import { render, screen } from '@testing-library/react';

import { DecisionFailureMessage } from './DecisionFailureMessage';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const KEY = 'change_proposal_viewer.decision.failure';

describe('DecisionFailureMessage', () => {
  it.each([
    { reason: 'not-found', key: 'not_found' },
    { reason: 'not-open', key: 'not_open' },
    { reason: 'not-allowed', key: 'not_allowed' },
    { reason: 'unknown', key: 'unknown' },
  ] as const)('announces a refused decision with its reason ($reason)', ({
    reason,
    key,
  }) => {
    render(
      <DecisionFailureMessage
        failure={{ type: 'refused', action: 'decision', reason }}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(`${KEY}.title.decision`);
    expect(alert.textContent).toContain(`${KEY}.reason.${key}`);
  });

  it('names the notification setting when that is what was refused', () => {
    render(
      <DecisionFailureMessage
        failure={{
          type: 'refused',
          action: 'per-page-notifications',
          reason: 'not-open',
        }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      `${KEY}.title.per_page_notifications`,
    );
  });

  it('does not call an unanswered action failed', () => {
    render(<DecisionFailureMessage failure={{ type: 'no-response' }} />);
    const { textContent } = screen.getByRole('alert');
    expect(textContent).toContain(`${KEY}.no_response`);
    expect(textContent).not.toContain(`${KEY}.title`);
  });
});

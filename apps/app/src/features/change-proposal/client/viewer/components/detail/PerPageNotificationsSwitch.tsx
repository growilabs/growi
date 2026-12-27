import { type JSX, useId } from 'react';
import { useTranslation } from 'next-i18next';
import { FormGroup, Input, Label } from 'reactstrap';

import type { ProposalDecision } from '../../stores/use-proposal-decision';

type PerPageNotificationsSwitchProps = {
  readonly value: boolean;
  readonly decision: Pick<
    ProposalDecision,
    'isBusy' | 'setPerPageNotifications'
  >;
};

// Shows only the value core returned, so it does not move until the refetch.
export const PerPageNotificationsSwitch = ({
  value,
  decision,
}: PerPageNotificationsSwitchProps): JSX.Element => {
  const { t } = useTranslation();
  const id = useId();
  const helpId = `${id}-help`;

  return (
    <div>
      <FormGroup switch className="mb-0">
        <Input
          id={id}
          type="switch"
          role="switch"
          aria-describedby={helpId}
          checked={value}
          // Keeps the keyboard focus, as DecisionButton does.
          aria-disabled={decision.isBusy}
          className={decision.isBusy ? 'opacity-50' : undefined}
          onChange={() => {
            if (!decision.isBusy) {
              decision.setPerPageNotifications(!value);
            }
          }}
        />
        <Label for={id} check>
          {t('change_proposal_viewer.decision.per_page_notifications.label')}
        </Label>
      </FormGroup>
      <div id={helpId} className="small text-body-secondary">
        {t('change_proposal_viewer.decision.per_page_notifications.help')}
      </div>
    </div>
  );
};

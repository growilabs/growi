import { useTranslation } from 'next-i18next';

import type { SaveSettingsOutcome } from './types';

type UseSaveResultMessageResult = {
  /** Success, or saved but not yet reflected in the chat service (`push.ok === false`). */
  readonly describeSaved: (outcome: SaveSettingsOutcome) => string;
  /** By `ErrorV3` code; any code not listed gets the generic sentence. */
  readonly describeSaveFailure: (errorCode: string | undefined) => string;
};

export const useSaveResultMessage = (): UseSaveResultMessageResult => {
  const { t } = useTranslation('admin');

  const failureMessages = new Map<string, () => string>([
    [
      'save-conflict',
      () => t('chat_integration.save_result.failure.save_conflict'),
    ],
    [
      'invalid-settings',
      () => t('chat_integration.save_result.failure.invalid_settings'),
    ],
    [
      'relation-not-found',
      () => t('chat_integration.save_result.failure.relation_not_found'),
    ],
  ]);

  return {
    describeSaved: (outcome) =>
      outcome.push.ok
        ? t('chat_integration.save_result.saved')
        : t('chat_integration.save_result.saved_not_yet_reflected'),
    describeSaveFailure: (errorCode) =>
      (errorCode == null ? undefined : failureMessages.get(errorCode)?.()) ??
      t('chat_integration.save_result.failure.generic'),
  };
};

import type { IUserHasId } from '@growi/core';

import type { CreatableOperationType } from '~/features/change-proposal/interfaces';
import type { ChangeProposalSettings } from '~/features/change-proposal/server';

export type WriteCapability =
  | {
      readonly offered: false;
      readonly reason: 'feature-disabled' | 'not-allowed-for-this-run';
    }
  | {
      readonly offered: true;
      readonly enabledOperationTypes: ReadonlySet<CreatableOperationType>;
    };

export type WriteCapabilityAccessToken =
  | { readonly kind: 'none' }
  | { readonly kind: 'legacy' }
  | { readonly kind: 'scoped'; readonly hasPageWriteScope: boolean };

export const decideWriteCapability = (input: {
  readonly settings: Pick<
    ChangeProposalSettings,
    'isEnabled' | 'enabledOperationTypes'
  >;
  readonly user: Pick<IUserHasId, 'readOnly'>;
  readonly accessToken: WriteCapabilityAccessToken;
}): WriteCapability => {
  const { settings, user, accessToken } = input;

  if (!settings.isEnabled || settings.enabledOperationTypes.size === 0) {
    return { offered: false, reason: 'feature-disabled' };
  }

  // Legacy API tokens are not scope-restricted, as in other routes.
  const lacksPageWriteScope =
    accessToken.kind === 'scoped' && !accessToken.hasPageWriteScope;
  if (user.readOnly === true || lacksPageWriteScope) {
    return { offered: false, reason: 'not-allowed-for-this-run' };
  }

  return {
    offered: true,
    enabledOperationTypes: settings.enabledOperationTypes,
  };
};

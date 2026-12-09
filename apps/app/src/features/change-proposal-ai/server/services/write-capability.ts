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
  throw new Error('not implemented: decideWriteCapability');
};

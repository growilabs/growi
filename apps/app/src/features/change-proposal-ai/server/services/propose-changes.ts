import type { IUserHasId } from '@growi/core';

import type {
  BasedOn,
  CreatableOperationType,
} from '~/features/change-proposal/interfaces';
import type { ChangeProposalService } from '~/features/change-proposal/server';

import type { ProposeChangesToolOutput } from '../../interfaces';
import type { RawOperation, UserText } from '../domain';

export type ProposeChangesContext = {
  readonly requester: IUserHasId;
  readonly threadId: string;
  readonly runId: string;
  readonly userText: UserText;
  readonly enabledOperationTypes: ReadonlySet<CreatableOperationType>;
  readonly isReadRecordCompleteInRun: boolean;
  readonly modelLabel: string;
  readonly request: { readonly ip?: string; readonly endpoint?: string };
  // from the post-message input proposalBase, never from the tool input
  readonly basedOn?: BasedOn;
  readonly coreService: ChangeProposalService;
};

export const proposeChanges = async (
  input: {
    readonly operations: readonly RawOperation[];
    readonly summary: string;
  },
  ctx: ProposeChangesContext,
): Promise<ProposeChangesToolOutput> => {
  throw new Error('not implemented: proposeChanges');
};

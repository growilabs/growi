import type { IUserHasId } from '@growi/core';

import type {
  CreatableOperationType,
  ResolvedOperationInput,
} from '~/features/change-proposal/interfaces';
import {
  type AssembleRejection,
  type GroupRejection,
  resolveOperationInputs,
} from '~/features/change-proposal/server';

import {
  type AiEditBodyRejection,
  checkAiEditBody,
  type RawOperation,
} from '../domain';

export type ResolveRejection =
  | GroupRejection
  | { readonly code: 'target-unavailable'; readonly operationIndex: number }
  | {
      readonly code: 'operation-type-disabled';
      readonly operationIndex: number;
    }
  | { readonly code: 'body-too-large' }
  | ({ readonly operationIndex: number } & (
      | AssembleRejection
      | AiEditBodyRejection
    ));

export type ResolveOperationsResult =
  | {
      readonly ok: true;
      readonly operations: readonly ResolvedOperationInput[];
      // sourceIndexes[i] is the index, in the AI's list, of the first operation behind operations[i]
      readonly sourceIndexes: readonly number[];
    }
  | { readonly ok: false; readonly rejection: ResolveRejection };

export const resolveOperations = (input: {
  readonly operations: readonly RawOperation[];
  readonly requester: IUserHasId;
  readonly enabledOperationTypes: ReadonlySet<CreatableOperationType>;
}): Promise<ResolveOperationsResult> =>
  resolveOperationInputs({ ...input, checkAssembledBody: checkAiEditBody });

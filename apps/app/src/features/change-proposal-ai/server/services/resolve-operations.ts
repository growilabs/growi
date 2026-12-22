import type { IUserHasId } from '@growi/core';

import type { CreatableOperationType } from '~/features/change-proposal/interfaces';
import {
  type ResolveOperationInputsResult,
  resolveOperationInputs,
} from '~/features/change-proposal/server';

import {
  type AiEditBodyRejection,
  checkAiEditBody,
  type RawOperation,
} from '../domain';

type CoreResult = ResolveOperationInputsResult<AiEditBodyRejection>;

// Only full-body edits are refused with these codes, and RawOperation has none
type FullEditRejection = {
  readonly code: 'conflicting-edits' | 'base-revision-changed';
};

export type ResolveRejection = Exclude<
  Extract<CoreResult, { ok: false }>['rejection'],
  FullEditRejection
>;

export type ResolveOperationsResult =
  | Extract<CoreResult, { ok: true }>
  | { readonly ok: false; readonly rejection: ResolveRejection };

export const resolveOperations = async (input: {
  readonly operations: readonly RawOperation[];
  readonly requester: IUserHasId;
  readonly enabledOperationTypes: ReadonlySet<CreatableOperationType>;
}): Promise<ResolveOperationsResult> => {
  const result = await resolveOperationInputs({
    ...input,
    checkAssembledBody: checkAiEditBody,
  });
  if (result.ok) return result;

  const { rejection } = result;
  if (
    rejection.code === 'conflicting-edits' ||
    rejection.code === 'base-revision-changed'
  ) {
    throw new Error(`Unexpected rejection: ${rejection.code}`);
  }
  return { ok: false, rejection };
};

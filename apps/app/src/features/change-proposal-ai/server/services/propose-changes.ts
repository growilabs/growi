import type { IUserHasId } from '@growi/core';

import {
  type BasedOn,
  type CreatableOperationInput,
  type CreatableOperationType,
  MAX_TOTAL_BODY_BYTES,
} from '~/features/change-proposal/interfaces';
import type {
  ChangeProposalService,
  ServiceError,
} from '~/features/change-proposal/server';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import type { ProposeChangesToolOutput } from '../../interfaces';
import {
  classifyWriteTargets,
  decideProposalRoute,
  type RawOperation,
  type UserText,
} from '../domain';
import type { ReadPage, ResolvedOperation } from '../models/types';
import { findNarrowerReadsPerTarget } from './audience-facts';
import { loadLedger } from './read-ledger';
import { type ResolveRejection, resolveOperations } from './resolve-operations';

const logger = loggerFactory(
  'growi:features:change-proposal-ai:services:propose-changes',
);

export const MAX_PROPOSALS_PER_RUN = 3;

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

type Rejected = Extract<ProposeChangesToolOutput, { result: 'rejected' }>;

// The page a move acts on is named by its current path, as for an edit
const pathOf = (op: ResolvedOperation): string =>
  op.type === 'create' ? op.path : op.page.path;

export const toCoreInput = (op: ResolvedOperation): CreatableOperationInput => {
  switch (op.type) {
    case 'edit':
      return {
        type: 'edit',
        pageId: op.page.id,
        baseRevisionId: op.baseRevisionId,
        body: op.body,
      };
    case 'create':
      return { type: 'create', path: op.path, body: op.body };
    case 'move':
      return {
        type: 'move',
        pageId: op.page.id,
        fromPath: op.page.path,
        toPath: op.toPath,
      };
  }
};

const fromResolveRejection = (rejection: ResolveRejection): Rejected => {
  switch (rejection.code) {
    case 'empty-operations':
    case 'multiple-move-operations':
      return { result: 'rejected', code: rejection.code };
    case 'edit-of-created-page':
    case 'empty-create-body':
    case 'duplicate-create-path':
    case 'target-unavailable':
    case 'operation-type-disabled':
    case 'empty-result':
      return {
        result: 'rejected',
        code: rejection.code,
        operationIndex: rejection.operationIndex,
      };
    case 'body-too-large':
      return {
        result: 'rejected',
        code: rejection.code,
        detail: `max ${MAX_TOTAL_BODY_BYTES} bytes`,
      };
    case 'edit-failed':
      return {
        result: 'rejected',
        code: rejection.code,
        operationIndex: rejection.operationIndex,
        detail: JSON.stringify(rejection.failure),
      };
    case 'shrinks-too-much':
      return {
        result: 'rejected',
        code: rejection.code,
        operationIndex: rejection.operationIndex,
        detail: JSON.stringify({
          baseChars: rejection.baseChars,
          resultChars: rejection.resultChars,
        }),
      };
  }
};

// core numbers operations in the merged list it received; the AI needs its own numbering
const withSourceIndex = (
  index: number | undefined,
  sourceIndexes: readonly number[],
): { operationIndex?: number } => {
  const operationIndex = index == null ? undefined : sourceIndexes[index];
  return operationIndex == null ? {} : { operationIndex };
};

const fromServiceError = (
  error: ServiceError,
  sourceIndexes: readonly number[],
): Rejected => {
  switch (error.code) {
    case 'input-rejected': {
      const { rejection } = error;
      const index = 'index' in rejection ? rejection.index : undefined;
      return {
        result: 'rejected',
        code: 'core-input-rejected',
        ...withSourceIndex(index, sourceIndexes),
        detail: rejection.code,
      };
    }
    case 'feature-disabled':
    case 'user-not-allowed':
      return { result: 'rejected', code: error.code };
    case 'daily-limit-reached':
      return {
        result: 'rejected',
        code: 'daily-limit-reached',
        detail: String(error.max),
      };
    case 'target-unavailable':
      return {
        result: 'rejected',
        code: 'target-unavailable',
        ...withSourceIndex(error.index, sourceIndexes),
      };
    case 'base-revision-mismatch':
      return {
        result: 'rejected',
        code: 'base-revision-changed',
        ...withSourceIndex(error.index, sourceIndexes),
      };
    // The original's operation key belongs to the original proposal, so it is not passed on
    case 'based-on-unavailable':
    case 'based-on-operation-not-eligible':
      return { result: 'rejected', code: error.code };
    // Not returned by a creation without reviewers (design.md「core の誤りの対応表」)
    case 'not-found':
    case 'not-open':
    case 'reviewers-disabled':
    case 'reviewer-not-found':
      return { result: 'rejected', code: 'core-unexpected-error' };
  }
};

const createViaCore = async (
  ctx: ProposeChangesContext,
  args: {
    readonly summary: string;
    readonly resolved: readonly ResolvedOperation[];
    readonly sourceIndexes: readonly number[];
    readonly readPages: readonly ReadPage[];
  },
): Promise<ProposeChangesToolOutput> => {
  const { summary, resolved, sourceIndexes, readPages } = args;
  const { modelLabel } = ctx;
  const created = await ctx.coreService.createProposal({
    requester: ctx.requester,
    entry: 'ai-chat',
    modelLabel,
    operations: resolved.map(toCoreInput),
    request: ctx.request,
    ...(ctx.basedOn == null ? {} : { basedOn: ctx.basedOn }),
  });
  if (!created.ok) {
    const rejected = fromServiceError(created.error, sourceIndexes);
    if (rejected.code === 'core-unexpected-error') {
      logger.error(
        `core returned an unexpected error ${created.error.code} on creating a proposal in thread ${ctx.threadId}`,
      );
    }
    return rejected;
  }
  const { proposalId } = created.value;

  // The proposal exists now; a failure past this point must not make the AI create it again
  try {
    await prisma.changeproposalairecords.createRecord({
      state: 'proposed',
      requester: ctx.requester._id.toString(),
      threadId: ctx.threadId,
      runId: ctx.runId,
      proposalId,
      summary,
      modelLabel,
      readPages,
      aiSuggestedOperationKeys: [],
      ...(ctx.basedOn == null ? {} : { basedOn: ctx.basedOn }),
    });
  } catch (err) {
    logger.error(
      `Failed to save the AI record of proposal ${proposalId} in thread ${ctx.threadId}`,
      err,
    );
  }

  const view = await ctx.coreService
    .getForViewer(proposalId, ctx.requester)
    .catch((err) => {
      logger.error(`Failed to read back proposal ${proposalId}`, err);
      return null;
    });
  if (view == null || !view.ok) {
    if (view != null) {
      logger.error(
        `Failed to read back proposal ${proposalId}: ${view.error.code}`,
      );
    }
    return { result: 'proposed', proposalId, operations: [] };
  }

  const operations = [...view.value.operations]
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((op) => {
      const source = op.index == null ? undefined : resolved[op.index];
      return source == null
        ? []
        : [
            {
              key: op.key,
              type: source.type,
              path: pathOf(source),
              status: op.status,
            },
          ];
    });
  return { result: 'proposed', proposalId, operations };
};

type ProposeChangesInput = {
  readonly operations: readonly RawOperation[];
  readonly summary: string;
};

const proposeOnce = async (
  input: ProposeChangesInput,
  ctx: ProposeChangesContext,
): Promise<ProposeChangesToolOutput> => {
  const count = await prisma.changeproposalairecords.countByRun(ctx.runId);
  if (count >= MAX_PROPOSALS_PER_RUN) {
    return { result: 'rejected', code: 'too-many-proposals-in-run' };
  }

  // The raw AI list goes in as is; resolveOperations validates and merges it once
  const resolvedResult = await resolveOperations({
    operations: input.operations,
    requester: ctx.requester,
    enabledOperationTypes: ctx.enabledOperationTypes,
  });
  if (!resolvedResult.ok) {
    return fromResolveRejection(resolvedResult.rejection);
  }
  const { operations: resolved, sourceIndexes } = resolvedResult;

  const classifications = classifyWriteTargets(resolved, ctx.userText);
  const ledger = await loadLedger(ctx.threadId);
  const narrowerPerOperation = await findNarrowerReadsPerTarget({
    targets: resolved,
    reads: ledger.entries,
    requesterId: ctx.requester._id.toString(),
  });
  const route = decideProposalRoute({
    classifications,
    narrowerReadPageIdsPerOperation: narrowerPerOperation,
    isReadRecordComplete: ledger.isComplete && ctx.isReadRecordCompleteInRun,
  });
  const readPages: ReadPage[] = ledger.entries.map(({ pageId, path }) => ({
    pageId,
    path,
  }));

  if (route.route === 'create') {
    return createViaCore(ctx, {
      summary: input.summary,
      resolved,
      sourceIndexes,
      readPages,
    });
  }

  const held = await prisma.changeproposalairecords.createRecord({
    state: 'held',
    requester: ctx.requester._id.toString(),
    threadId: ctx.threadId,
    runId: ctx.runId,
    summary: input.summary,
    modelLabel: ctx.modelLabel,
    readPages,
    holdReasons: route.reasons,
    operations: resolved.map((op, i) => ({
      ...op,
      isAiSuggestion: classifications[i].isAiSuggestion,
      narrowerReadPageIds: narrowerPerOperation[i],
    })),
    ...(ctx.basedOn == null ? {} : { basedOn: ctx.basedOn }),
  });

  if (route.aiSuggestedIndices.length > 0) {
    const suggestedPageIds = route.aiSuggestedIndices.flatMap((i) => {
      const op = resolved[i];
      return op.type === 'create' ? [] : [op.page.id];
    });
    // IDs only (requirement 4.8); narrower-read page IDs never reach a log (requirement 5.9)
    logger.warn(
      `AI suggested write targets the user did not name: thread ${ctx.threadId}, draft ${held._id}, pages [${suggestedPageIds.join(', ')}]`,
    );
  }

  return {
    result: 'held',
    draftId: held._id,
    reasons: route.reasons,
    operations: resolved.map((op, i) => ({
      type: op.type,
      path: pathOf(op),
      isAiSuggestion: classifications[i].isAiSuggestion,
    })),
  };
};

// Kind, code and ids only: no bodies, page names or narrower reads (design.md Monitoring)
const logOutcome = (
  output: ProposeChangesToolOutput,
  threadId: string,
): void => {
  switch (output.result) {
    case 'proposed':
      logger.info(
        `proposed: proposal ${output.proposalId}, thread ${threadId}`,
      );
      return;
    case 'held':
      logger.info(
        `held (${output.reasons.join(', ')}): draft ${output.draftId}, thread ${threadId}`,
      );
      return;
    case 'rejected':
      logger.info(`rejected (${output.code}): thread ${threadId}`);
      return;
    case 'context_error':
      logger.info(`context error: thread ${threadId}`);
      return;
  }
};

// Mastra runs the tool calls of one step in parallel, so the per-run count check and the
// record save must not interleave. Assumes one run lives in one request in one process.
const runQueues = new Map<string, Promise<unknown>>();

export const proposeChanges = (
  input: ProposeChangesInput,
  ctx: ProposeChangesContext,
): Promise<ProposeChangesToolOutput> => {
  const previous = runQueues.get(ctx.runId) ?? Promise.resolve();
  const current = previous
    .catch(() => undefined)
    .then(() => proposeOnce(input, ctx));
  runQueues.set(ctx.runId, current);
  return current
    .then((output) => {
      logOutcome(output, ctx.threadId);
      return output;
    })
    .finally(() => {
      if (runQueues.get(ctx.runId) === current) {
        runQueues.delete(ctx.runId);
      }
    });
};

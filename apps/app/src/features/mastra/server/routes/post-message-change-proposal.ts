import type { IUserHasId } from '@growi/core';
import { SCOPE } from '@growi/core';
import type { AccessTokenParserReq } from '@growi/core/dist/interfaces/server';
import type { StorageThreadType } from '@mastra/core/memory';
import mongoose from 'mongoose';

import type { BasedOn } from '~/features/change-proposal/interfaces';
import {
  type ChangeProposalService,
  MODEL_LABEL_MAX_CODE_POINTS,
  readChangeProposalSettings,
} from '~/features/change-proposal/server';
import {
  decideWriteCapability,
  markIncompleteIfExists,
  startLedger,
  type UserText,
  type WriteCapability,
  type WriteCapabilityAccessToken,
} from '~/features/change-proposal-ai/server';
import { parseModelKey } from '~/features/mastra/interfaces/model-key';
import { extractAccessToken } from '~/server/middlewares/access-token-parser/extract-access-token';
import { AccessToken } from '~/server/models/access-token';
import loggerFactory from '~/utils/logger';

import { buildModelDisplayNameResolver } from '../services/ai-sdk-modules/resolve-model-display-name';
import type {
  ChangeProposalRunContext,
  ReadRecordingContext,
} from '../services/mastra-modules/types/request-context';

const logger = loggerFactory(
  'growi:routes:apiv3:mastra:post-message-change-proposal',
);

const MAX_STEPS_WITH_PROPOSAL_TOOL = 20;
const MAX_STEPS_WITHOUT_PROPOSAL_TOOL = 10;

type MessageLike = {
  readonly role: string;
  readonly parts: readonly { readonly type: string; readonly text?: unknown }[];
};

type UserModelWithApiToken = {
  findUserByApiToken: (apiToken: string) => Promise<unknown>;
};

// The middleware does not record which kind of token authenticated the
// request, so it is told apart here. Only a token that is a legacy API token
// (the same lookup as parserForApiToken) is unrestricted; any other token,
// including an unknown or since-expired one, is treated as scoped so that it
// fails closed. AccessToken.validateTokenScopes is not used: it does not
// await its lookup.
const resolveAccessTokenKind = async (
  req: AccessTokenParserReq,
): Promise<WriteCapabilityAccessToken> => {
  const token = extractAccessToken(req);
  if (token == null) {
    return { kind: 'none' };
  }
  const User = mongoose.model<unknown, UserModelWithApiToken>('User');
  if ((await User.findUserByApiToken(token)) != null) {
    return { kind: 'legacy' };
  }
  const hasPageWriteScope =
    (await AccessToken.findUserIdByToken(token, [SCOPE.WRITE.FEATURES.PAGE])) !=
    null;
  return { kind: 'scoped', hasPageWriteScope };
};

// Only what the user wrote, so text the AI produced cannot name a target as
// "specified by the user" (requirement 4.1).
const extractUserText = (messages: readonly MessageLike[]): UserText =>
  messages
    .filter((message) => message.role === 'user')
    .flatMap((message) => message.parts)
    .flatMap((part) =>
      part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
    );

// Core refuses a whole proposal whose label exceeds the limit, so cut it here
// by code points (a surrogate pair is never split).
const truncateModelLabel = (label: string): string => {
  const codePoints = Array.from(label);
  return codePoints.length <= MODEL_LABEL_MAX_CODE_POINTS
    ? label
    : codePoints.slice(0, MODEL_LABEL_MAX_CODE_POINTS).join('');
};

const resolveModelLabel = async (modelKey: string): Promise<string> => {
  const parsed = parseModelKey(modelKey);
  if (parsed == null) {
    return truncateModelLabel(modelKey);
  }
  const resolveName = await buildModelDisplayNameResolver([parsed.provider]);
  return truncateModelLabel(resolveName(parsed.provider, parsed.modelId));
};

const prepareReadRecording = async (args: {
  readonly isFeatureEnabled: boolean;
  readonly thread: Pick<StorageThreadType, 'id' | 'createdAt'>;
  readonly requesterId: string;
  readonly runStartedAt: Date;
}): Promise<ReadRecordingContext | undefined> => {
  const { isFeatureEnabled, thread, requesterId, runStartedAt } = args;

  if (!isFeatureEnabled) {
    // Reads while disabled are not recorded, so a later enabled run must not
    // trust the ledger as complete.
    try {
      await markIncompleteIfExists(thread.id);
    } catch (err) {
      logger.error(
        `Failed to mark the read ledger of thread ${thread.id} incomplete`,
        err,
      );
    }
    return undefined;
  }

  const readRecording: ReadRecordingContext = {
    threadId: thread.id,
    isComplete: true,
  };
  try {
    await startLedger({
      threadId: thread.id,
      requesterId,
      threadCreatedAt: new Date(thread.createdAt),
      runStartedAt,
    });
  } catch (err) {
    logger.error(`Failed to start the read ledger of thread ${thread.id}`, err);
    readRecording.isComplete = false;
  }
  return readRecording;
};

type ChangeProposalRunSetup = {
  readonly writeCapability: WriteCapability;
  readonly readRecording?: ReadRecordingContext;
  readonly changeProposal?: ChangeProposalRunContext;
  readonly maxSteps: number;
};

/**
 * Decides whether this chat run offers the write tool and builds the
 * request-context values for it (design.md "post-message（変更）").
 */
export const prepareChangeProposalRun = async (args: {
  readonly req: AccessTokenParserReq & {
    readonly user: IUserHasId;
    readonly ip?: string;
    readonly originalUrl?: string;
  };
  readonly thread: Pick<StorageThreadType, 'id' | 'createdAt'>;
  readonly runStartedAt: Date;
  readonly messages: readonly MessageLike[];
  readonly proposalBase: BasedOn | undefined;
  readonly effectiveModelKey: string;
  readonly getCoreService: () => ChangeProposalService;
}): Promise<ChangeProposalRunSetup> => {
  const { req, thread, runStartedAt, messages, proposalBase } = args;

  const writeCapability = decideWriteCapability({
    settings: readChangeProposalSettings(),
    user: req.user,
    accessToken: await resolveAccessTokenKind(req),
  });

  const readRecording = await prepareReadRecording({
    isFeatureEnabled:
      writeCapability.offered || writeCapability.reason !== 'feature-disabled',
    thread,
    requesterId: req.user._id.toString(),
    runStartedAt,
  });

  if (!writeCapability.offered) {
    return {
      writeCapability,
      readRecording,
      maxSteps: MAX_STEPS_WITHOUT_PROPOSAL_TOOL,
    };
  }

  const changeProposal: ChangeProposalRunContext = {
    threadId: thread.id,
    runId: crypto.randomUUID(),
    userText: extractUserText(messages),
    enabledOperationTypes: writeCapability.enabledOperationTypes,
    modelLabel: await resolveModelLabel(args.effectiveModelKey),
    request: { ip: req.ip, endpoint: req.originalUrl },
    // Rebuilt field by field so no extra input field reaches core
    ...(proposalBase == null
      ? {}
      : {
          basedOn: {
            proposalId: proposalBase.proposalId,
            relation: proposalBase.relation,
            operationKeys: [...proposalBase.operationKeys],
          },
        }),
    coreService: args.getCoreService(),
  };

  return {
    writeCapability,
    readRecording,
    changeProposal,
    maxSteps: MAX_STEPS_WITH_PROPOSAL_TOOL,
  };
};

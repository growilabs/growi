import type { IUserHasId } from '@growi/core';
import { SCOPE } from '@growi/core';
import { ErrorV3 } from '@growi/core/dist/models';
import { toAISdkStream } from '@mastra/ai-sdk';
import type { AIV6Type } from '@mastra/core/agent/message-list';
import { RequestContext } from '@mastra/core/request-context';
import {
  createUIMessageStream,
  pipeUIMessageStreamToResponse,
  validateUIMessages,
} from 'ai';
import type { Request, RequestHandler } from 'express';

import {
  createUsageMeter,
  type UsageMeter,
  type UsageMeterOutcome,
} from '~/features/ai-usage/server';
import type { BasedOn } from '~/features/change-proposal/interfaces';
import { createCoreServiceGetter } from '~/features/change-proposal-ai/server';
import type Crowi from '~/server/crowi';
import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import { apiV3FormValidator } from '~/server/middlewares/apiv3-form-validator';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import loggerFactory from '~/utils/logger';

import type { CustomUIMessageMetadata } from '../../interfaces/chat-message';
import { resolveEffectiveModelKey } from '../services/ai-sdk-modules/llm-providers/effective-model-key';
import { getProviderOptionsForModel } from '../services/ai-sdk-modules/resolve-provider-options';
import { getOrCreateThread } from '../services/get-or-create-thread';
import { mastra } from '../services/mastra-modules';
import type { MastraRequestContextShape } from '../services/mastra-modules/types/request-context';
import { resolveChatErrorMessage } from './chat-error-message';
import { prepareChangeProposalRun } from './post-message-change-proposal';
import { buildPostMessageValidator } from './post-message-validator';

const logger = loggerFactory('growi:routes:apiv3:mastra:post-message-handler');

type ReqBody = {
  threadId?: string;
  // Per-request model selection (Req 4.3, 4.6). The composite `${provider}/${modelId}`
  // key. Untrusted: the handler rounds it via resolveEffectiveModelKey (the single
  // allow-list checkpoint), so an out-of-allowlist / omitted value is collapsed to
  // the default model rather than rejected here.
  modelKey?: string;
  messages: AIV6Type.UIMessage[];
  // Original of a follow-up / rework request, chosen by the proposer's button
  proposalBase?: BasedOn;
};

type Req = Request<Record<string, string>, Response, ReqBody> & {
  user: IUserHasId;
};

type PostMessageHandlersFactory = (crowi: Crowi) => RequestHandler[];

export const postMessageHandlersFactory: PostMessageHandlersFactory = (
  crowi,
) => {
  const loginRequiredStrictly = loginRequiredFactory(crowi);
  const getCoreService = createCoreServiceGetter(crowi);

  const validator = buildPostMessageValidator(validateUIMessages);

  return [
    accessTokenParser([SCOPE.WRITE.FEATURES.AI], {
      acceptLegacy: true,
    }),
    loginRequiredStrictly,
    ...validator,
    apiV3FormValidator,
    async (req: Req, res: ApiV3Response) => {
      // Taken before the thread may be created, so a thread created by this
      // run counts as newer than the run (see startLedger)
      const runStartedAt = new Date();
      const { threadId, modelKey, messages, proposalBase } = req.body;

      const growiAgent = mastra.getAgent('growiAgent');
      const memory = await growiAgent.getMemory();
      if (memory == null) {
        return res.apiv3Err(new ErrorV3('Mastra Memory is not available'), 500);
      }

      const thread = await getOrCreateThread({
        memory,
        resourceId: req.user._id.toString(),
        threadId,
      });

      const requestContext = new RequestContext<MastraRequestContextShape>();

      // Request-scoped context the agent's tools read at execute time: the
      // logged-in user (for viewer-aware page access) and the search service
      // (for the full-text search tool). AI-enabled gating is handled at the
      // router level (see ./index.ts).
      requestContext.set('user', req.user);
      requestContext.set('searchService', crowi.searchService);

      // Every exit after the meter is created closes it: `execute`'s finally once
      // the stream is consumed, or the catch below when setup fails first.
      let usageMeter: UsageMeter | undefined;

      try {
        // Resolve the effective modelKey ONCE per request — the single allow-list
        // rounding checkpoint: an out-of-allowlist / undefined modelKey is collapsed
        // to the default here (warning at most once). The resolved key is threaded
        // to BOTH the agent's dynamic model fn (via requestContext) and the
        // providerOptions lookup, so they can never diverge and the fallback is not
        // re-evaluated / re-warned downstream (Req 4.3/4.6). resolveMastraModel
        // re-validates the key inside the model fn, but for this already-resolved key
        // that is an idempotent defense-in-depth pass (no second warning).
        const effectiveModelKey = resolveEffectiveModelKey(modelKey);
        requestContext.set('modelKey', effectiveModelKey);

        const changeProposalRun = await prepareChangeProposalRun({
          req,
          thread,
          runStartedAt,
          messages,
          proposalBase,
          effectiveModelKey,
          getCoreService,
        });
        requestContext.set(
          'writeCapability',
          changeProposalRun.writeCapability,
        );
        if (changeProposalRun.readRecording != null) {
          requestContext.set('readRecording', changeProposalRun.readRecording);
        }
        if (changeProposalRun.changeProposal != null) {
          requestContext.set(
            'changeProposal',
            changeProposalRun.changeProposal,
          );
        }

        const meter = createUsageMeter({
          userId: req.user._id.toString(),
          feature: 'chat',
          modelKey: effectiveModelKey,
        });
        usageMeter = meter;
        requestContext.set('usageMeter', meter);

        const stream = await growiAgent.stream(messages, {
          requestContext,
          maxSteps: changeProposalRun.maxSteps,
          memory: {
            thread: thread.id,
            resource: thread.resourceId,
          },
          // Provider options for the EFFECTIVE model (Req 2.8/4.3), looked up from
          // the already-resolved key (no re-resolution), so they always match the
          // model the agent builds; {} when that model declares none. Each operator
          // sets their own provider namespace per allowed model; the AI SDK reads
          // only the active provider's key.
          providerOptions: getProviderOptionsForModel(effectiveModelKey),
        });

        // Use pipeUIMessageStreamToResponse for Express servers
        // Express requires piping to ServerResponse object, not returning Web API Response
        // See: https://ai-sdk.dev/cookbook/api-servers/express#ui-message-stream
        // Example: https://github.com/vercel/ai/blob/c5e2a7c22eb8d9392705d1e87458b1d4af9c6ec9/examples/express/src/server.ts
        // A streaming failure (e.g. a misconfigured / unsupported model) arrives
        // as an error *chunk* from toAISdkStream — NOT a thrown exception — so it
        // never reaches createUIMessageStream's onError. The chunk converter calls
        // toAISdkStream's own onError to build the chunk text, so that is the
        // primary sanitize point. createUIMessageStream's onError covers the rare
        // execute-level throw (e.g. `stream.usage` rejecting): it must stay,
        // because that hook's DEFAULT (getErrorMessage) forwards the RAW message
        // — dropping it would leak detail on that path.
        //
        // Forward only a safe message: an AISDKError's provider-authored text
        // (one line), never the stack / responseBody / url, and never a
        // non-AISDK (possibly GROWI-internal) error's message (OWASP
        // LLM02/LLM09). The full error is logged server-side.
        const onChatError = (error: unknown): string => {
          logger.error(error);
          return resolveChatErrorMessage(error);
        };

        const uiMessageStream = createUIMessageStream({
          originalMessages: messages,
          onError: onChatError,
          execute: async ({ writer }) => {
            let outcome: UsageMeterOutcome = 'failed';
            try {
              // Workaround for https://github.com/mastra-ai/mastra/issues/11884#issuecomment-3799153269
              // toAISdkStream() returns a ReadableStream that lacks [Symbol.asyncIterator]
              // in the TypeScript types, so iterate manually via a reader.
              const reader = toAISdkStream(stream, {
                from: 'agent',
                version: 'v6',
                sendReasoning: true,
                // Primary sanitize point: the agent→UI chunk converter calls this
                // with the original error to build the error chunk's text.
                onError: onChatError,
              }).getReader();

              while (true) {
                // biome-ignore lint/performance/noAwaitInLoops: necessary to read stream sequentially
                const { value, done } = await reader.read();
                if (done) break;
                writer.write(value);
              }

              const [usage, finishReason, steps] = await Promise.all([
                stream.usage,
                stream.finishReason,
                stream.steps,
              ]);

              // Typed against the shared CustomUIMessageMetadata so the written
              // shape stays in sync with what the client reads as
              // `message.metadata` (see ../../interfaces/chat-message). The
              // relayed mastra chunks carry `unknown` metadata, so the stream
              // itself is left ungenerified; this annotation is the write-side
              // contract.
              const messageMetadata: CustomUIMessageMetadata = { finishReason };
              writer.write({ type: 'message-metadata', messageMetadata });

              logger.info(
                {
                  finishReason,
                  stepCount: steps.length,
                  inputTokens: usage.inputTokens,
                  outputTokens: usage.outputTokens,
                  totalTokens: usage.totalTokens,
                  reasoningTokens: usage.reasoningTokens,
                },
                'Stream finished',
              );

              outcome = finishReason === 'error' ? 'failed' : 'completed';
            } finally {
              meter.close({ outcome });
            }
          },
        });

        return pipeUIMessageStreamToResponse({
          response: res,
          stream: uiMessageStream,
          // Bypass Express `compression()` middleware (it honours `no-transform`)
          // and disable nginx proxy buffering so SSE chunks reach the client
          // immediately instead of being buffered until the stream ends.
          headers: {
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
          },
        });
      } catch (error) {
        usageMeter?.close({ outcome: 'failed' });
        logger.error(error);
        if (!res.headersSent) {
          return res.apiv3Err(new ErrorV3('Failed to post message'));
        }
      }
    },
  ];
};

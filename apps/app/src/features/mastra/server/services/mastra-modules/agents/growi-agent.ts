import { Agent } from '@mastra/core/agent';
import type { RequestContext } from '@mastra/core/request-context';

import { resolveMastraModel } from '../../ai-sdk-modules/resolve-mastra-model';
import { meterModelForRequest } from '../../usage-metering';
import { memory } from '../memory';
import { fullTextSearchTool } from '../tools/full-text-search-tool';
import { getPageContentTool } from '../tools/get-page-content-tool';
import { proposeChangesTool } from '../tools/propose-changes-tool';
import {
  extractContentReads,
  extractSearchReads,
  withReadRecording,
} from '../tools/with-read-recording';
import type { MastraRequestContextShape } from '../types/request-context';
import {
  buildGrowiAgentInstructions,
  resolveGrowiAgentRunMode,
} from './growi-agent-instructions';

// Registration keys stay the same: the chat UI reads tool parts by them.
const readTools = {
  fullTextSearchTool: withReadRecording(fullTextSearchTool, extractSearchReads),
  getPageContentTool: withReadRecording(
    getPageContentTool,
    extractContentReads,
  ),
};

const writeTools = { ...readTools, proposeChangesTool };

export type GrowiAgentTools = typeof readTools | typeof writeTools;

export const resolveGrowiAgentTools = (
  ctx: RequestContext<MastraRequestContextShape>,
): GrowiAgentTools =>
  resolveGrowiAgentRunMode(ctx) === 'offered' ? writeTools : readTools;

export const growiAgent = new Agent({
  id: 'growiAgent',
  name: 'GROWI Agent',
  // Instructions and tools depend on whether this run offers the write tool;
  // the parameters are typed like `model` below for the same reason.
  instructions: ({
    requestContext,
  }: {
    requestContext: RequestContext<MastraRequestContextShape>;
  }) => buildGrowiAgentInstructions(requestContext),

  // Resolve the model per request (DynamicArgument<MastraModelConfig>): the
  // function runs at use time, not at import time, so constructing the agent
  // never throws even when the provider/API key are unconfigured (Req 4.3). The
  // per-request `modelKey` is read from the RequestContext, where post-message has
  // already stored the EFFECTIVE (allow-list-resolved) key; resolveMastraModel
  // re-validates it against the allow-list, which for that already-resolved key is
  // an idempotent defense-in-depth pass (the client value was rounded upstream, so
  // it is never trusted here either). resolveMastraModel is async (it lazily
  // imports only the selected provider's `@ai-sdk/*` SDK), and DynamicArgument
  // permits a Promise return, so the model function is async as well. On
  // misconfiguration it rejects; the rejection surfaces at request time when the
  // agent awaits the model and is handled by the post-message route's existing
  // try/catch (Req 4.3). Its message carries only the provider name / missing-var
  // name — never the API key (Req 1.9).
  //
  // The parameter is annotated with the shared shape so `get('modelKey')` is
  // typed as `string | undefined` (the agent is constructed without an explicit
  // TRequestContext, so it would otherwise be `RequestContext<unknown>`).
  //
  // The resolved model is wrapped per request, after resolveMastraModel's cache,
  // so the cache keeps the unwrapped model shared by every request.
  model: async ({
    requestContext,
  }: {
    requestContext: RequestContext<MastraRequestContextShape>;
  }) =>
    meterModelForRequest(
      requestContext,
      'chat',
      await resolveMastraModel(requestContext.get('modelKey')),
    ),
  tools: ({
    requestContext,
  }: {
    requestContext: RequestContext<MastraRequestContextShape>;
  }) => resolveGrowiAgentTools(requestContext),
  memory,
});

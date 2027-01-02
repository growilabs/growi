// Drives the real post-message middleware chain (access token parser, login
// check, validator) and the real growiAgent against MongoDB, replacing only
// the LLM (MockLanguageModelV3), the thread store (in memory), the model
// display name lookup and the usage write.
import type { IUserHasId } from '@growi/core';
import { SCOPE } from '@growi/core/dist/interfaces';
import type { MastraModelConfig } from '@mastra/core/llm';
import { RequestContext } from '@mastra/core/request-context';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import express from 'express';
import mongoose, { type HydratedDocument } from 'mongoose';
import request from 'supertest';
import { v7 as uuid } from 'uuid';

import { getInstance } from '^/test/setup/crowi';

import { createApplierTestKit } from '~/features/change-proposal/server/services/proposal-applier.test-kit';
import { buildModelKey } from '~/features/mastra/interfaces/model-key';
import type Crowi from '~/server/crowi';
import { AccessToken } from '~/server/models/access-token';
import type { PageDocument } from '~/server/models/page';
import { UserStatus } from '~/server/models/user/conts';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import { growiAgent } from '../services/mastra-modules/agents/growi-agent';
import { memory } from '../services/mastra-modules/memory';
import type { MastraRequestContextShape } from '../services/mastra-modules/types/request-context';
import { postMessageHandlersFactory } from './post-message';

const { modelHolder, modelKeyHolder, displayNameHolder } = vi.hoisted(() => ({
  modelHolder: { current: undefined as MastraModelConfig | undefined },
  modelKeyHolder: { current: 'openai/gpt-4o' },
  displayNameHolder: { current: undefined as string | undefined },
}));

vi.mock('~/features/ai-usage/server/services/record-ai-usage', () => ({
  recordAiUsage: async () => undefined,
}));
vi.mock('../services/ai-sdk-modules/llm-providers/effective-model-key', () => ({
  resolveEffectiveModelKey: () => modelKeyHolder.current,
}));
vi.mock('../services/ai-sdk-modules/resolve-provider-options', () => ({
  getProviderOptionsForModel: () => ({}),
}));
vi.mock('../services/ai-sdk-modules/resolve-mastra-model', () => ({
  resolveMastraModel: () =>
    modelHolder.current == null
      ? Promise.reject(new Error('no model planned for this test'))
      : Promise.resolve(modelHolder.current),
}));
vi.mock('../services/ai-sdk-modules/resolve-model-display-name', () => ({
  buildModelDisplayNameResolver:
    async () => (_provider: string, modelId: string) =>
      displayNameHolder.current ?? `Display of ${modelId}`,
}));
vi.mock('../services/mastra-modules/memory', async () => {
  const { Memory } = await import('@mastra/memory');
  const { InMemoryStore } = await import('@mastra/core/storage');
  return { memory: new Memory({ storage: new InMemoryStore() }) };
});
vi.mock('../services/mastra-modules', async () => {
  const { growiAgent } = await import(
    '../services/mastra-modules/agents/growi-agent'
  );
  return { mastra: { getAgent: () => growiAgent } };
});

const PREFIX = '/cp-ai-post-message-integ';
const TEST_IP = '10.0.0.201';
const READ_ONLY_USERNAME = 'cpAiPostMessageReadOnly';
const LEGACY_API_TOKEN = 'cp-ai-post-message-integ-legacy-api-token';

type StreamPart =
  Awaited<
    ReturnType<MockLanguageModelV3['doStream']>
  >['stream'] extends ReadableStream<infer T>
    ? T
    : never;

const USAGE = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Step =
  | { kind: 'text' }
  | { kind: 'read-page'; pageId: string }
  | { kind: 'search' };

const toStreamParts = (step: Step): StreamPart[] => {
  if (step.kind === 'text') {
    return [
      { type: 'stream-start', warnings: [] },
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: 'done' },
      { type: 'text-end', id: 't' },
      {
        type: 'finish',
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: USAGE,
      },
    ];
  }
  const call =
    step.kind === 'read-page'
      ? {
          toolName: 'getPageContentTool',
          input: JSON.stringify({ pageId: step.pageId }),
        }
      : {
          toolName: 'fullTextSearchTool',
          input: JSON.stringify({ query: 'anything' }),
        };
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'tool-call', toolCallId: 'call-1', ...call },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
      usage: USAGE,
    },
  ];
};

// Each doStream call answers the next planned agent step.
const planModel = (plan: readonly Step[] = [{ kind: 'text' }]) => {
  let next = 0;
  const model = new MockLanguageModelV3({
    provider: 'mock',
    modelId: 'mock-model',
    doStream: () => {
      const step = plan[next];
      next += 1;
      if (step == null) {
        return Promise.reject(
          new Error('the model was called more times than planned'),
        );
      }
      return Promise.resolve({
        stream: simulateReadableStream({ chunks: toStreamParts(step) }),
      });
    },
  });
  modelHolder.current = model;
  return model;
};

type UIMessage = {
  id: string;
  role: 'user' | 'assistant';
  parts: { type: 'text'; text: string }[];
};

const userMessage = (text: string): UIMessage => ({
  id: uuid(),
  role: 'user',
  parts: [{ type: 'text', text }],
});

describe('POST /_api/v3/mastra/message (change proposal integration)', () => {
  let crowi: Crowi;
  let app: express.Application;
  let currentUser: IUserHasId | undefined;
  let readOnlyUser: HydratedDocument<IUserHasId>;
  let aiOnlyToken: string;
  let aiAndPageWriteToken: string;
  let page: HydratedDocument<PageDocument>;
  const kit = createApplierTestKit({
    getCrowi: () => crowi,
    prefix: PREFIX,
    ip: TEST_IP,
    usernames: {
      requester: 'cpAiPostMessageRequester',
      subscriber: 'cpAiPostMessageSubscriber',
      other: 'cpAiPostMessageOther',
    },
  });
  const { users } = kit;
  const threadIds: string[] = [];

  const newThreadId = (): string => {
    const threadId = uuid();
    threadIds.push(threadId);
    return threadId;
  };

  const streamSpy = vi.spyOn(growiAgent, 'stream');

  // The options of the single growiAgent.stream call this request made.
  // Agent.stream is overloaded, so the spy's call type lacks the options.
  const lastStreamOptions = (): {
    readonly maxSteps?: unknown;
    readonly requestContext?: unknown;
  } => {
    expect(streamSpy).toHaveBeenCalledTimes(1);
    const args: readonly unknown[] = streamSpy.mock.calls[0];
    const options = args[1];
    if (typeof options !== 'object' || options == null) {
      throw new Error('growiAgent.stream was called without options');
    }
    return options;
  };

  const lastRequestContext = (): RequestContext<MastraRequestContextShape> => {
    const { requestContext } = lastStreamOptions();
    if (!(requestContext instanceof RequestContext)) {
      throw new Error('growiAgent.stream was called without a request context');
    }
    // The handler builds it as RequestContext<MastraRequestContextShape>
    return requestContext as RequestContext<MastraRequestContextShape>;
  };

  const offeredToolNames = (model: MockLanguageModelV3): string[] =>
    (model.doStreamCalls[0].tools ?? []).map((tool) => tool.name);

  const post = (
    body: object,
    options: { readonly bearer?: string } = {},
  ): request.Test => {
    const req = request(app)
      .post('/_api/v3/mastra/message')
      .set('X-Forwarded-For', TEST_IP);
    if (options.bearer != null) {
      req.set('Authorization', `Bearer ${options.bearer}`);
    }
    return req.send(body);
  };

  const postText = (
    text: string,
    extra: object = {},
    options: { readonly bearer?: string } = {},
  ) =>
    post(
      { threadId: newThreadId(), messages: [userMessage(text)], ...extra },
      options,
    );

  const setWriteFeature = (isEnabled: boolean) =>
    configManager.updateConfigs({
      'app:changeProposalEnabled': isEnabled,
      'changeProposal:isEditEnabled': true,
      'changeProposal:isCreateEnabled': true,
      'changeProposal:isMoveEnabled': false,
    });

  const findLedger = (threadId: string) =>
    prisma.aichatreadledgers.findFirst({ where: { threadId } });

  beforeAll(async () => {
    crowi = await getInstance();
    await kit.setUp();
    page = await kit.createPage('read-target');

    readOnlyUser = await mongoose.model<IUserHasId>('User').create({
      name: READ_ONLY_USERNAME,
      username: READ_ONLY_USERNAME,
      email: `${READ_ONLY_USERNAME}@example.com`,
      status: UserStatus.STATUS_ACTIVE,
      readOnly: true,
    });
    await mongoose
      .model<IUserHasId>('User')
      .updateOne({ _id: users.requester._id }, { apiToken: LEGACY_API_TOKEN });

    const oneDayLater = new Date(Date.now() + 1000 * 60 * 60 * 24);
    // Every scoped token needs the AI write scope to pass the route's parser
    aiOnlyToken = (
      await AccessToken.generateToken(users.requester._id, oneDayLater, [
        SCOPE.WRITE.FEATURES.AI,
      ])
    ).token;
    aiAndPageWriteToken = (
      await AccessToken.generateToken(users.requester._id, oneDayLater, [
        SCOPE.WRITE.FEATURES.AI,
        SCOPE.WRITE.FEATURES.PAGE,
      ])
    ).token;

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);
    app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use((req: express.Request & { user?: IUserHasId }, res, next) => {
      Object.assign(res, responseHelpers.response);
      if (currentUser != null) {
        req.user = currentUser;
      }
      next();
    });
    app.post('/_api/v3/mastra/message', postMessageHandlersFactory(crowi));
  }, 120_000);

  beforeEach(async () => {
    currentUser = users.requester;
    modelKeyHolder.current = buildModelKey('openai', 'gpt-4o');
    displayNameHolder.current = undefined;
    streamSpy.mockClear();
    await setWriteFeature(true);
  });

  afterAll(async () => {
    streamSpy.mockRestore();
    await prisma.aichatreadledgers.deleteMany({
      where: { threadId: { in: threadIds } },
    });
    await AccessToken.deleteAllTokensByUserId(users.requester._id);
    await mongoose.model('User').deleteMany({ username: READ_ONLY_USERNAME });
    await configManager.updateConfigs(
      {
        'changeProposal:isEditEnabled': undefined,
        'changeProposal:isCreateEnabled': undefined,
        'changeProposal:isMoveEnabled': undefined,
      },
      { removeIfUndefined: true },
    );
    await kit.tearDown();
  }, 60_000);

  describe('read ledger (Req 12.3)', () => {
    it('records the pages a run reads while the write feature is enabled', async () => {
      planModel([
        { kind: 'read-page', pageId: page._id.toString() },
        { kind: 'text' },
      ]);
      const threadId = newThreadId();

      const res = await post({
        threadId,
        messages: [userMessage('show me the page')],
      });

      expect(res.status).toBe(200);
      const ledger = await findLedger(threadId);
      expect(ledger?.isIncomplete).toBe(false);
      expect(ledger?.entries.map((e) => e.pageId)).toEqual([
        page._id.toString(),
      ]);
    });

    it('creates no ledger and writes nothing on reads while the write feature is disabled', async () => {
      await setWriteFeature(false);
      const model = planModel([
        { kind: 'read-page', pageId: page._id.toString() },
        { kind: 'text' },
      ]);
      const threadId = newThreadId();

      const res = await post({
        threadId,
        messages: [userMessage('show me the page')],
      });

      expect(res.status).toBe(200);
      // The page was actually read in this run
      expect(model.doStreamCalls).toHaveLength(2);
      expect(await findLedger(threadId)).toBeNull();
    });

    it('marks an existing ledger incomplete when a run happens while the feature is disabled', async () => {
      planModel();
      const threadId = newThreadId();
      await post({ threadId, messages: [userMessage('first')] });
      expect((await findLedger(threadId))?.isIncomplete).toBe(false);

      await setWriteFeature(false);
      planModel();
      await post({ threadId, messages: [userMessage('second')] });

      expect((await findLedger(threadId))?.isIncomplete).toBe(true);
    });

    it('starts the ledger of a thread created before this run as incomplete', async () => {
      const threadId = newThreadId();
      await memory.createThread({
        resourceId: users.requester._id.toString(),
        threadId,
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 5);
      });
      planModel();

      await post({ threadId, messages: [userMessage('hello')] });

      expect((await findLedger(threadId))?.isIncomplete).toBe(true);
    });
  });

  describe('whether the write tool is offered (Req 1.1–1.4, 11.2, 11.3)', () => {
    it('offers the write tool with 20 steps to a writable user while the feature is enabled', async () => {
      const model = planModel();

      const res = await postText('edit something');

      expect(res.status).toBe(200);
      expect(offeredToolNames(model)).toContain('proposeChangesTool');
      expect(lastStreamOptions().maxSteps).toBe(20);
      expect(lastRequestContext().get('changeProposal')).toBeDefined();
    });

    it.each([
      [
        'a read-only user',
        () => {
          currentUser = readOnlyUser;
          return Promise.resolve({});
        },
      ],
      [
        'a disabled write feature',
        async () => {
          await setWriteFeature(false);
          return {};
        },
      ],
      [
        'a scoped token without the page write scope',
        () => {
          currentUser = undefined;
          return Promise.resolve({ bearer: aiOnlyToken });
        },
      ],
    ])('does not offer the write tool, keeping 10 steps, for %s', async (_label, arrange) => {
      const options = await arrange();
      const model = planModel();

      const res = await postText('edit something', {}, options);

      expect(res.status).toBe(200);
      expect(offeredToolNames(model)).not.toContain('proposeChangesTool');
      expect(offeredToolNames(model)).toEqual(
        expect.arrayContaining(['fullTextSearchTool', 'getPageContentTool']),
      );
      expect(lastStreamOptions().maxSteps).toBe(10);
      expect(lastRequestContext().get('changeProposal')).toBeUndefined();
    });

    it.each([
      ['a scoped token with the page write scope', () => aiAndPageWriteToken],
      ['a legacy API token', () => LEGACY_API_TOKEN],
    ])('offers the write tool for %s', async (_label, token) => {
      currentUser = undefined;
      const model = planModel();

      const res = await postText('edit something', {}, { bearer: token() });

      expect(res.status).toBe(200);
      expect(offeredToolNames(model)).toContain('proposeChangesTool');
      expect(lastStreamOptions().maxSteps).toBe(20);
    });
  });

  describe('the run context of a run that offers the write tool', () => {
    it('passes only the text the user wrote, leaving out the AI messages (Req 4.1)', async () => {
      planModel();
      const messages: UIMessage[] = [
        userMessage(`please edit ${page.path}`),
        {
          id: uuid(),
          role: 'assistant',
          parts: [{ type: 'text', text: 'I will also edit /ai-chosen-page' }],
        },
        userMessage('and keep the tone'),
      ];

      await post({ threadId: newThreadId(), messages });

      expect(lastRequestContext().get('changeProposal')?.userText).toEqual([
        `please edit ${page.path}`,
        'and keep the tone',
      ]);
    });

    it('holds the thread, a run id, the enabled operation types, the model label and the request info', async () => {
      planModel();
      const threadId = newThreadId();

      await post({ threadId, messages: [userMessage('edit')] });

      const runContext = lastRequestContext().get('changeProposal');
      expect(runContext).toMatchObject({
        threadId,
        modelLabel: 'Display of gpt-4o',
        request: { ip: TEST_IP, endpoint: '/_api/v3/mastra/message' },
      });
      expect(runContext?.runId).toEqual(expect.any(String));
      expect([...(runContext?.enabledOperationTypes ?? [])].sort()).toEqual([
        'create',
        'edit',
      ]);
      expect(runContext?.basedOn).toBeUndefined();
    });

    it('gives every run a new run id', async () => {
      planModel();
      await postText('first');
      const firstRunId = lastRequestContext().get('changeProposal')?.runId;
      streamSpy.mockClear();
      planModel();
      await postText('second');

      expect(lastRequestContext().get('changeProposal')?.runId).not.toBe(
        firstRunId,
      );
    });

    it('holds the same core service instance across runs (Req 7.1)', async () => {
      planModel();
      await postText('first');
      const first = lastRequestContext().get('changeProposal')?.coreService;
      streamSpy.mockClear();
      planModel();
      await postText('second');
      const second = lastRequestContext().get('changeProposal')?.coreService;

      expect(first?.createProposal).toEqual(expect.any(Function));
      expect(first?.getForViewer).toEqual(expect.any(Function));
      expect(second).toBe(first);
    });

    it('truncates a model label longer than 100 code points to exactly 100 code points', async () => {
      // 60 surrogate pairs (120 UTF-16 units) followed by ASCII
      displayNameHolder.current = `${'𝒜'.repeat(60)}${'b'.repeat(60)}`;
      planModel();

      await postText('edit');

      const label = lastRequestContext().get('changeProposal')?.modelLabel;
      expect(label).toBe(`${'𝒜'.repeat(60)}${'b'.repeat(40)}`);
      expect(Array.from(label ?? '')).toHaveLength(100);
    });

    it('keeps a model label of exactly 100 code points as it is', async () => {
      displayNameHolder.current = '𝒜'.repeat(100);
      planModel();

      await postText('edit');

      expect(lastRequestContext().get('changeProposal')?.modelLabel).toBe(
        '𝒜'.repeat(100),
      );
    });
  });

  describe('proposalBase (Req 13.2, 13.4, 14.2)', () => {
    const proposalBase = {
      proposalId: new mongoose.Types.ObjectId().toString(),
      relation: 'rework',
      operationKeys: ['key-1', 'key-2'],
    };

    it('puts a well-formed proposalBase into the run context as basedOn, without extra fields', async () => {
      planModel();

      const res = await postText('rework it', {
        proposalBase: { ...proposalBase, extra: 'ignored' },
      });

      expect(res.status).toBe(200);
      expect(lastRequestContext().get('changeProposal')?.basedOn).toStrictEqual(
        proposalBase,
      );
    });

    it.each([
      ['a non-ObjectId proposalId', { ...proposalBase, proposalId: 'abc' }],
      ['an unknown relation', { ...proposalBase, relation: 'revert' }],
      ['no operation keys', { ...proposalBase, operationKeys: [] }],
      [
        'more than 100 operation keys',
        {
          ...proposalBase,
          operationKeys: Array.from({ length: 101 }, (_, i) => `key-${i}`),
        },
      ],
    ])('answers 400 to a proposalBase with %s without running the agent', async (_label, base) => {
      planModel();

      const res = await postText('rework it', { proposalBase: base });

      expect(res.status).toBe(400);
      expect(streamSpy).not.toHaveBeenCalled();
    });
  });
});

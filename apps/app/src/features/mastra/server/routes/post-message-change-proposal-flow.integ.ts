// End-to-end runs from the chat API to a Change Proposal: the real
// post-message middleware chain, the real growiAgent and its tools, the real
// change-proposal-ai routes and core, against MongoDB. Only the LLM
// (MockLanguageModelV3, scripted per step), the thread store (in memory), the
// model display name lookup, the usage write and the search service (the
// integration Crowi has no Elasticsearch) are replaced.
import type { IPageHasId, IUserHasId } from '@growi/core';
import { getIdStringForRef } from '@growi/core';
import type { MastraModelConfig } from '@mastra/core/llm';
import { RequestContext } from '@mastra/core/request-context';
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';
import express from 'express';
import type { HydratedDocument } from 'mongoose';
import request from 'supertest';
import { v7 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type {
  AutoApplyPolicy,
  BasedOn,
  CreatableOperationInput,
} from '~/features/change-proposal/interfaces';
import {
  type ChangeProposalService,
  createChangeProposalService,
} from '~/features/change-proposal/server';
import { createApplierTestKit } from '~/features/change-proposal/server/services/proposal-applier.test-kit';
import type {
  HeldDraftView,
  ProposeChangesToolOutput,
} from '~/features/change-proposal-ai/interfaces';
import { createChangeProposalAiRouter } from '~/features/change-proposal-ai/server';
import { buildModelKey } from '~/features/mastra/interfaces/model-key';
import type Crowi from '~/server/crowi';
import { InAppNotification } from '~/server/models/in-app-notification';
import type { PageDocument } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import type SearchService from '~/server/service/search';
import { prisma } from '~/utils/prisma';

import { growiAgent } from '../services/mastra-modules/agents/growi-agent';
import {
  BASE_INSTRUCTIONS,
  BASED_ON_INSTRUCTIONS,
  WRITE_INSTRUCTIONS,
} from '../services/mastra-modules/agents/growi-agent-instructions';
import type { MastraRequestContextShape } from '../services/mastra-modules/types/request-context';
import { postMessageHandlersFactory } from './post-message';

const { modelHolder } = vi.hoisted(() => ({
  modelHolder: { current: undefined as MastraModelConfig | undefined },
}));

vi.mock('~/features/ai-usage/server/services/record-ai-usage', () => ({
  recordAiUsage: async () => undefined,
}));
vi.mock('../services/ai-sdk-modules/llm-providers/effective-model-key', () => ({
  resolveEffectiveModelKey: () => 'openai/gpt-4o',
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
      `Display of ${modelId}`,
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

const PREFIX = '/cp-ai-chat-flow-integ';
const TEST_IP = '10.0.0.211';
const AI_MOUNT_PATH = '/_api/v3/change-proposal-ai';

type StreamPart =
  Awaited<
    ReturnType<MockLanguageModelV3['doStream']>
  >['stream'] extends ReadableStream<infer T>
    ? T
    : never;

type Prompt = MockLanguageModelV3['doStreamCalls'][number]['prompt'];

const USAGE = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type ToolName =
  | 'fullTextSearchTool'
  | 'getPageContentTool'
  | 'proposeChangesTool';

type Step =
  | { readonly kind: 'text' }
  | {
      readonly kind: 'tool';
      readonly toolName: ToolName;
      readonly input: object;
    };

const text: Step = { kind: 'text' };
const search = (query: string): Step => ({
  kind: 'tool',
  toolName: 'fullTextSearchTool',
  input: { query },
});
const read = (page: HydratedDocument<PageDocument>): Step => ({
  kind: 'tool',
  toolName: 'getPageContentTool',
  input: { pageId: page._id.toString() },
});
const propose = (summary: string, operations: readonly object[]): Step => ({
  kind: 'tool',
  toolName: 'proposeChangesTool',
  input: { summary, operations },
});
const editOf = (
  page: HydratedDocument<PageDocument>,
  oldString: string,
  newString: string,
) => ({
  type: 'edit',
  pageId: page._id.toString(),
  edits: [{ oldString, newString }],
});

// One tool call per step: Mastra runs the calls of one step in parallel.
const toolCallIdOf = (stepIndex: number) => `call-${stepIndex}`;

const toStreamParts = (step: Step, stepIndex: number): StreamPart[] => {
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
  return [
    { type: 'stream-start', warnings: [] },
    {
      type: 'tool-call',
      toolCallId: toolCallIdOf(stepIndex),
      toolName: step.toolName,
      input: JSON.stringify(step.input),
    },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
      usage: USAGE,
    },
  ];
};

// Each doStream call answers the next planned agent step.
const planModel = (plan: readonly Step[]): MockLanguageModelV3 => {
  let next = 0;
  const model = new MockLanguageModelV3({
    provider: 'mock',
    modelId: 'mock-model',
    doStream: () => {
      const stepIndex = next;
      const step = plan[stepIndex];
      next += 1;
      if (step == null) {
        return Promise.reject(
          new Error('the model was called more times than planned'),
        );
      }
      return Promise.resolve({
        stream: simulateReadableStream({
          chunks: toStreamParts(step, stepIndex),
        }),
      });
    },
  });
  modelHolder.current = model;
  return model;
};

// The output a tool returned to the model for the call made at stepIndex, as
// the model sees it in the prompt of the step after it.
const toolOutputSeenByModel = (
  model: MockLanguageModelV3,
  stepIndex: number,
): unknown => {
  const prompt: Prompt = model.doStreamCalls[stepIndex + 1].prompt;
  const part = prompt
    .flatMap((message) => (message.role === 'tool' ? message.content : []))
    .find(
      (p) =>
        p.type === 'tool-result' && p.toolCallId === toolCallIdOf(stepIndex),
    );
  if (part?.type !== 'tool-result') {
    throw new Error(`no tool result for step ${stepIndex} in the next prompt`);
  }
  if (part.output.type !== 'json') {
    throw new Error(`tool result of step ${stepIndex} is ${part.output.type}`);
  }
  return part.output.value;
};

const proposeOutputSeenByModel = (
  model: MockLanguageModelV3,
  stepIndex: number,
): ProposeChangesToolOutput =>
  // The value is the proposeChangesTool's own return value
  toolOutputSeenByModel(model, stepIndex) as ProposeChangesToolOutput;

const systemPromptOf = (model: MockLanguageModelV3): string =>
  model.doStreamCalls[0].prompt
    .flatMap((message) => (message.role === 'system' ? [message.content] : []))
    .join('\n');

const userMessage = (body: string) => ({
  id: uuid(),
  role: 'user',
  parts: [{ type: 'text', text: body }],
});

// Paths between spaces, so each one counts as specified by the user (Req 4.1).
const mentioning = (
  ...pages: readonly HydratedDocument<PageDocument>[]
): string => `please update ${pages.map((p) => p.path).join(' ')} now`;

const expectProposed = (
  output: ProposeChangesToolOutput,
): Extract<ProposeChangesToolOutput, { result: 'proposed' }> => {
  if (output.result !== 'proposed') {
    throw new Error(`expected proposed, got ${JSON.stringify(output)}`);
  }
  return output;
};

describe('chat API to Change Proposal (end to end)', () => {
  let crowi: Crowi;
  let app: express.Application;
  // Builds the originals of follow-up and rework runs, with the kit's applier
  let setupCore: ChangeProposalService;
  let currentUser: IUserHasId | undefined;
  let emitSpy: { mockRestore: () => void } | undefined;
  let originalSearchService: SearchService;
  // Pages the search service answers with, set per test
  let searchHits: readonly HydratedDocument<PageDocument>[] = [];
  const searchService = mock<SearchService>({ isElasticsearchEnabled: true });
  const kit = createApplierTestKit({
    getCrowi: () => crowi,
    prefix: PREFIX,
    ip: TEST_IP,
    usernames: {
      requester: 'cpAiChatFlowRequester',
      subscriber: 'cpAiChatFlowSubscriber',
      other: 'cpAiChatFlowOther',
    },
  });
  const { users } = kit;
  const threadIds: string[] = [];

  const streamSpy = vi.spyOn(growiAgent, 'stream');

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

  const lastRunId = (): string => {
    const runId = lastRequestContext().get('changeProposal')?.runId;
    if (runId == null) {
      throw new Error('the run did not offer the write tool');
    }
    return runId;
  };

  // A new thread per chat run: an existing thread starts its read ledger as
  // incomplete, which would hold every proposal.
  const chat = (message: string, extra: object = {}) => {
    const threadId = uuid();
    threadIds.push(threadId);
    return request(app)
      .post('/_api/v3/mastra/message')
      .set('X-Forwarded-For', TEST_IP)
      .send({ threadId, messages: [userMessage(message)], ...extra });
  };

  const setWriteFeature = (isEnabled: boolean) =>
    configManager.updateConfigs({
      'app:changeProposalEnabled': isEnabled,
      'changeProposal:isEditEnabled': true,
      'changeProposal:isCreateEnabled': true,
      'changeProposal:isMoveEnabled': false,
    });

  const setPolicy = (policy: AutoApplyPolicy) =>
    configManager.updateConfigs({ 'changeProposal:autoApplyPolicy': policy });

  const recordsOfRun = (runId: string) =>
    prisma.changeproposalairecords.findMany({ where: { runId } });

  const bodyOf = async (pageId: string): Promise<string | undefined> => {
    const page = await kit.findPage(pageId);
    const revision = await prisma.revisions.findUnique({
      where: { id: page.revision?.toString() },
    });
    return revision?.body;
  };

  const editInputOf = async (
    page: HydratedDocument<PageDocument>,
    body: string,
  ): Promise<CreatableOperationInput> => {
    const latest = await kit.findPage(page._id);
    if (latest.revision == null) {
      throw new Error(`${latest.path} has no revision`);
    }
    return {
      type: 'edit',
      pageId: latest._id.toString(),
      baseRevisionId: getIdStringForRef(latest.revision),
      body,
    };
  };

  const createOriginal = async (
    operations: readonly CreatableOperationInput[],
  ): Promise<string> => {
    const result = await setupCore.createProposal({
      requester: users.requester,
      entry: 'ai-chat',
      operations,
    });
    await kit.waitForPageOperationsToFinish();
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.value.proposalId;
  };

  const approveAll = async (proposalId: string): Promise<void> => {
    const result = await setupCore.approve(proposalId, {
      user: users.requester,
      channel: 'ui',
      trigger: { kind: 'background' },
    });
    await kit.waitForPageOperationsToFinish();
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  };

  const humanEdit = async (
    page: HydratedDocument<PageDocument>,
    body: string,
  ): Promise<void> => {
    await crowi.pageService.updatePage(
      await kit.findPage(page._id),
      body,
      null,
      users.other,
      {},
    );
    await kit.waitForPageOperationsToFinish();
  };

  const snapshotOf = async (proposalId: string, key: string) => {
    const stored = await kit.reload(proposalId);
    const op = kit.operationOf(stored, key);
    return {
      lifecycle: stored.lifecycle,
      status: op.status,
      reason: op.reason,
      revertedByProposalId: op.revertedByProposalId,
    };
  };

  beforeAll(async () => {
    crowi = await getInstance();
    await kit.setUp();
    setupCore = createChangeProposalService(crowi, {
      applier: kit.newApplier(),
    });
    originalSearchService = crowi.searchService;
    crowi.searchService = searchService;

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
    // The production wiring: the router builds its own core service
    app.use(AI_MOUNT_PATH, createChangeProposalAiRouter(crowi));
  }, 120_000);

  beforeEach(async () => {
    currentUser = users.requester;
    streamSpy.mockClear();
    searchHits = [];
    searchService.searchKeyword.mockResolvedValue([
      { data: [], meta: { total: 0, hitsCount: 0 } },
      null,
    ]);
    searchService.formatSearchResult.mockImplementation(async () => ({
      // The tool reads only _id and path of each hit
      data: searchHits.map((page) => ({
        data: mock<IPageHasId>({ _id: page._id.toString(), path: page.path }),
      })),
      meta: { total: searchHits.length, hitsCount: searchHits.length },
    }));
    // Page events have async listeners (search, vault) unrelated to this test.
    emitSpy = vi
      .spyOn(crowi.pageService.pageEvent, 'emit')
      .mockReturnValue(true);
    await setWriteFeature(true);
    await setPolicy('none');
  });

  afterEach(async () => {
    await kit.waitForPageOperationsToFinish();
    emitSpy?.mockRestore();
  });

  afterAll(async () => {
    streamSpy.mockRestore();
    crowi.searchService = originalSearchService;
    const requester = users.requester._id.toString();
    const proposalIds = (
      await prisma.changeproposals.findMany({
        where: { requester },
        select: { id: true },
      })
    ).map((p) => p.id);
    await InAppNotification.deleteMany({ target: { $in: proposalIds } });
    await prisma.activities.deleteMany({
      where: { target: { in: proposalIds } },
    });
    await prisma.changeproposalairecords.deleteMany({ where: { requester } });
    await prisma.aichatreadledgers.deleteMany({
      where: { threadId: { in: threadIds } },
    });
    await prisma.changeproposals.deleteMany({
      where: { id: { in: proposalIds } },
    });
    await configManager.updateConfigs(
      {
        'changeProposal:isEditEnabled': undefined,
        'changeProposal:isCreateEnabled': undefined,
        'changeProposal:isMoveEnabled': undefined,
        'changeProposal:autoApplyPolicy': undefined,
      },
      { removeIfUndefined: true },
    );
    await kit.tearDown();
  }, 60_000);

  it('turns search, three reads, a call whose old string is missing and a corrected call into one proposal within the step limit (Req 11.1, 11.2, 7.1)', async () => {
    const pages = [
      await kit.createPage('multi-a'),
      await kit.createPage('multi-b'),
      await kit.createPage('multi-c'),
    ];
    searchHits = pages;
    const model = planModel([
      search('base body'),
      read(pages[0]),
      read(pages[1]),
      read(pages[2]),
      propose('first try', [
        editOf(pages[0], 'base body', 'a'),
        editOf(pages[1], 'text that is not on the page', 'b'),
      ]),
      propose(
        'update three pages',
        pages.map((page, i) => editOf(page, 'base', `edited ${i}`)),
      ),
      text,
    ]);

    const res = await chat(mentioning(...pages));

    expect(res.status).toBe(200);
    expect(lastStreamOptions().maxSteps).toBe(20);
    expect(model.doStreamCalls).toHaveLength(7);
    expect(toolOutputSeenByModel(model, 0)).toMatchObject({
      result: 'ok',
      totalCount: 3,
    });

    expect(proposeOutputSeenByModel(model, 4)).toMatchObject({
      result: 'rejected',
      code: 'edit-failed',
      operationIndex: 1,
    });
    const rejected = proposeOutputSeenByModel(model, 4);
    expect(
      rejected.result === 'rejected' && rejected.detail != null
        ? JSON.parse(rejected.detail)
        : undefined,
    ).toEqual({ kind: 'not-found', editIndex: 0 });

    const proposed = expectProposed(proposeOutputSeenByModel(model, 5));
    expect(proposed.operations).toEqual(
      pages.map((page) => ({
        key: expect.any(String),
        type: 'edit',
        path: page.path,
        status: 'pending',
      })),
    );

    // The rejected call saved nothing: the run holds exactly one record
    const records = await recordsOfRun(lastRunId());
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      state: 'proposed',
      proposalId: proposed.proposalId,
      summary: 'update three pages',
      modelLabel: 'Display of gpt-4o',
    });
    expect(records[0].readPages.map((p) => p.pageId).sort()).toEqual(
      pages.map((p) => p._id.toString()).sort(),
    );

    const proposal = await kit.reload(proposed.proposalId);
    expect(proposal.entry).toBe('ai-chat');
    expect(
      proposal.operations.map((op) =>
        op.type === 'edit' ? [op.type, op.pageId, op.body] : [op.type],
      ),
    ).toEqual(
      pages.map((page, i) => ['edit', page._id.toString(), `edited ${i} body`]),
    );
  });

  describe('created right away or held for the requester (Req 4.6, 4.7, 7.1, 7.4, 7.5)', () => {
    it('creates a Change Proposal right away for an edit of a page the user named', async () => {
      const page = await kit.createPage('named');
      const model = planModel([
        read(page),
        propose('named edit', [editOf(page, 'base', 'named')]),
        text,
      ]);

      const res = await chat(mentioning(page));

      expect(res.status).toBe(200);
      const proposed = expectProposed(proposeOutputSeenByModel(model, 1));
      const proposal = await kit.reload(proposed.proposalId);
      expect(proposal).toMatchObject({
        entry: 'ai-chat',
        requester: users.requester._id.toString(),
        modelLabel: 'Display of gpt-4o',
      });
      expect(proposal.operations.map((op) => op.status)).toEqual(['pending']);
      expect(await recordsOfRun(lastRunId())).toEqual([
        expect.objectContaining({
          state: 'proposed',
          proposalId: proposed.proposalId,
        }),
      ]);
    });

    it('holds a proposal with an AI suggestion, then creates a Change Proposal of the operations the requester chose through the held-draft API', async () => {
      const named = await kit.createPage('held-named');
      const suggested = await kit.createPage('held-suggested');
      const model = planModel([
        read(named),
        read(suggested),
        propose('named and suggested', [
          editOf(named, 'base', 'named'),
          editOf(suggested, 'base', 'suggested'),
        ]),
        text,
      ]);
      const proposalsBefore = await prisma.changeproposals.count({
        where: { requester: users.requester._id.toString() },
      });

      const res = await chat(mentioning(named));

      expect(res.status).toBe(200);
      const held = proposeOutputSeenByModel(model, 2);
      if (held.result !== 'held') {
        throw new Error(`expected held, got ${JSON.stringify(held)}`);
      }
      expect(held.reasons).toEqual(['ai-suggested-target']);
      expect(
        await prisma.changeproposals.count({
          where: { requester: users.requester._id.toString() },
        }),
      ).toBe(proposalsBefore);

      const draftRes = await request(app)
        .get(`${AI_MOUNT_PATH}/drafts/${held.draftId}`)
        .set('X-Forwarded-For', TEST_IP);
      expect(draftRes.status).toBe(200);
      const draft: HeldDraftView = draftRes.body.draft;
      const opOf = (page: HydratedDocument<PageDocument>) => {
        const op = draft.operations.find(
          (o) => o.page?.id === page._id.toString(),
        );
        if (op == null) throw new Error(`no operation for ${page.path}`);
        return op;
      };
      expect(opOf(named).isAiSuggestion).toBe(false);
      expect(opOf(suggested).isAiSuggestion).toBe(true);

      // The requester leaves the AI suggestion unselected
      const confirmRes = await request(app)
        .post(`${AI_MOUNT_PATH}/drafts/${held.draftId}/confirm`)
        .set('X-Forwarded-For', TEST_IP)
        .send({ includeOperationKeys: [opOf(named).key] });

      expect(confirmRes.status).toBe(200);
      const { proposalId } = confirmRes.body.result;
      const proposal = await kit.reload(proposalId);
      expect(proposal.entry).toBe('ai-chat');
      expect(
        proposal.operations.map((op) =>
          op.type === 'edit' ? op.pageId : op.type,
        ),
      ).toEqual([named._id.toString()]);
      expect(
        await prisma.changeproposalairecords.findDraftForRequester(
          held.draftId,
          users.requester._id.toString(),
        ),
      ).toMatchObject({ state: 'proposed', proposalId });
    });
  });

  describe('runs built on an earlier proposal (Req 13.2, 13.3, 14.3, 14.4)', () => {
    it('links a follow-up of a stale operation to the original proposal and operation, leaving the original operation as it was', async () => {
      const applied = await kit.createPage('follow-up-applied');
      const staled = await kit.createPage('follow-up-staled');
      const originalId = await createOriginal([
        await editInputOf(applied, 'first proposal'),
        await editInputOf(staled, 'proposal that goes stale'),
      ]);
      await humanEdit(staled, 'human edit');
      await approveAll(originalId);
      const staleKey = (await kit.reload(originalId)).operations[1].key;
      const before = await snapshotOf(originalId, staleKey);
      expect(before).toMatchObject({ lifecycle: 'settled', status: 'stale' });
      const proposalBase: BasedOn = {
        proposalId: originalId,
        relation: 'follow-up',
        operationKeys: [staleKey],
      };
      const model = planModel([
        read(staled),
        propose('redo on top of the human edit', [
          editOf(staled, 'human edit', 'human edit, then the proposal'),
        ]),
        text,
      ]);

      const res = await chat(mentioning(staled), { proposalBase });

      expect(res.status).toBe(200);
      expect(systemPromptOf(model)).toContain(
        BASED_ON_INSTRUCTIONS['follow-up'],
      );
      const proposed = expectProposed(proposeOutputSeenByModel(model, 1));
      expect((await kit.reload(proposed.proposalId)).basedOn).toEqual(
        proposalBase,
      );
      expect(await snapshotOf(originalId, staleKey)).toEqual(before);
      const view = await setupCore.getForViewer(originalId, users.requester);
      if (!view.ok) throw new Error(JSON.stringify(view.error));
      expect(
        view.value.operations.find((op) => op.key === staleKey)
          ?.linkedProposals,
      ).toEqual([{ proposalId: proposed.proposalId, relation: 'follow-up' }]);
    });

    it('keeps every operation of a rework pending even when the auto-apply policy is "all"', async () => {
      const page = await kit.createPage('rework');
      const originalId = await createOriginal([
        await editInputOf(page, 'applied proposal'),
      ]);
      await approveAll(originalId);
      const [appliedKey] = (await kit.reload(originalId)).operations.map(
        (op) => op.key,
      );
      const before = await snapshotOf(originalId, appliedKey);
      expect(before.status).toBe('applied');
      await setPolicy('all');
      const model = planModel([
        read(page),
        propose('rethink it', [
          editOf(page, 'applied proposal', 'reworked proposal'),
        ]),
        text,
      ]);

      const res = await chat(mentioning(page), {
        proposalBase: {
          proposalId: originalId,
          relation: 'rework',
          operationKeys: [appliedKey],
        },
      });

      expect(res.status).toBe(200);
      expect(systemPromptOf(model)).toContain(BASED_ON_INSTRUCTIONS.rework);
      const proposed = expectProposed(proposeOutputSeenByModel(model, 1));
      expect(proposed.operations.map((op) => op.status)).toEqual(['pending']);
      const rework = await kit.reload(proposed.proposalId);
      expect(rework.operations.map((op) => [op.status, op.approvedAt])).toEqual(
        [['pending', undefined]],
      );
      expect(await bodyOf(page._id.toString())).toBe('applied proposal');
      expect(await snapshotOf(originalId, appliedKey)).toEqual(before);
    });
  });

  // Revalidation Triggers of ai-agentic-search's design.md
  describe('revalidation of ai-agentic-search', () => {
    it('keeps user, searchService and modelKey beside the three new request-context items', async () => {
      planModel([text]);

      await chat('hello');

      const ctx = lastRequestContext();
      expect(ctx.get('user')?._id.toString()).toBe(
        users.requester._id.toString(),
      );
      expect(ctx.get('searchService')).toBe(searchService);
      expect(ctx.get('modelKey')).toBe(buildModelKey('openai', 'gpt-4o'));
      expect(ctx.get('writeCapability')).toMatchObject({ offered: true });
      expect(ctx.get('changeProposal')).toBeDefined();
      expect(ctx.get('readRecording')).toMatchObject({ isComplete: true });
    });

    it('returns the same read-tool outputs to the model whether or not the write feature is enabled', async () => {
      const page = await kit.createPage('read-tools');
      searchHits = [page];
      const plan = [search('base body'), read(page), text];
      const runOnce = async () => {
        streamSpy.mockClear();
        const model = planModel(plan);
        const res = await chat(`what does ${page.path} say`);
        expect(res.status).toBe(200);
        return [0, 1].map((i) => toolOutputSeenByModel(model, i));
      };

      const enabled = await runOnce();
      await setWriteFeature(false);
      const disabled = await runOnce();

      expect(enabled).toEqual(disabled);
      expect(enabled[0]).toMatchObject({
        result: 'ok',
        hits: [{ pageId: page._id.toString(), pagePath: page.path }],
      });
      expect(enabled[1]).toMatchObject({ result: 'ok' });
    });

    it('keeps the English base instructions and the respond-in-the-user-language rule in a run that offers the write tool', async () => {
      const model = planModel([text]);

      await chat('hello');

      const system = systemPromptOf(model);
      expect(system).toContain(BASE_INSTRUCTIONS + WRITE_INSTRUCTIONS);
      expect(system).toContain(
        "ALWAYS RESPOND IN THE SAME LANGUAGE AS THE USER'S INPUT.",
      );
    });
  });
});

/**
 * POST /summary against the real Crowi stack. Mocked throughout: the Mastra
 * registry barrel and toAISdkStream (cannot load under vitest), and
 * model-key resolution.
 */

import type { IUserHasId } from '@growi/core';
import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import mongoose, { type HydratedDocument, Types } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import { ActionGroupSize, SupportedAction } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import { generateAddActivityMiddleware } from '~/server/middlewares/add-activity';
import type { PageDocument, PageModel } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

const mocks = vi.hoisted(() => ({ getAgent: vi.fn() }));

vi.mock('~/features/mastra/server/services/mastra-modules', () => ({
  mastra: { getAgent: mocks.getAgent },
}));

vi.mock('@mastra/ai-sdk', () => ({
  toAISdkStream: (stream: { uiChunks: unknown[] }) =>
    new ReadableStream({
      start(controller) {
        for (const chunk of stream.uiChunks) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    }),
}));

vi.mock('../services/ai-sdk-modules/llm-providers/effective-model-key', () => ({
  resolveEffectiveModelKey: () => 'openai/test-model',
}));
vi.mock('../services/ai-sdk-modules/resolve-provider-options', () => ({
  getProviderOptionsForModel: () => ({}),
}));

const TEST_USERNAME = 'summarize-message-integ-user';

const SUMMARY_CHUNKS = [
  { type: 'start' },
  { type: 'text-start', id: 'text-1' },
  { type: 'text-delta', id: 'text-1', delta: 'A summary.' },
  { type: 'text-end', id: 'text-1' },
  { type: 'finish' },
];

async function waitForActivityRows(
  where: { id: string },
  maxWaitMs = 5000,
): Promise<Awaited<ReturnType<typeof prisma.activities.findMany>>> {
  const startTime = Date.now();
  while (Date.now() - startTime < maxWaitMs) {
    // biome-ignore lint/performance/noAwaitInLoops: polling until the async settle lands
    const rows = await prisma.activities.findMany({ where });
    if (rows.length > 0) {
      return rows;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `no activity row appeared within ${maxWaitMs}ms for ${JSON.stringify(where)}`,
  );
}

// Drift guard (rules/activity-recording.md Rule 1): the PAGE_AI_SUMMARIZE row
// must settle with its operator. The emit runs inside the stream's `execute`,
// before the response ends; moved after the response finishes, the fail-safe
// finalizer clears the pending context first and the row settles with
// `user: null`. Real: addActivity, the ActivityService listener, settle,
// prisma, and the route's HTTP stream. The Page lookup is mocked here.
describe('POST /summary — settles PAGE_AI_SUMMARIZE with its operator (drift guard)', () => {
  let crowi: Crowi;
  let testUser: IUserHasId;
  const activityIds: string[] = [];

  beforeAll(async () => {
    crowi = await getInstance();
    testUser = await crowi.models.User.create({
      name: 'Summarize Message Integ User',
      username: TEST_USERNAME,
      email: 'summarize-message-integ@example.com',
    });
  }, 120_000);

  beforeEach(async () => {
    await configManager.updateConfigs({
      'app:auditLogEnabled': true,
      'app:auditLogActionGroupSize': ActionGroupSize.Large,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma.activities.deleteMany({ where: { id: { in: activityIds } } });
    await crowi.models.User.deleteMany({ username: TEST_USERNAME });
    await configManager.updateConfigs(
      {
        'app:auditLogEnabled': undefined,
        'app:auditLogActionGroupSize': undefined,
      },
      { removeIfUndefined: true },
    );
  });

  it('records the summarize row with the requesting user', async () => {
    const page = {
      _id: new Types.ObjectId(),
      path: '/summarize-message-integ-target',
      revision: new Types.ObjectId(),
    };
    vi.spyOn(
      mongoose.model<PageDocument, PageModel>('Page'),
      'findByIdAndViewer',
    ).mockResolvedValue(page as unknown as HydratedDocument<PageDocument>);

    mocks.getAgent.mockReturnValue({
      stream: async () => ({
        uiChunks: SUMMARY_CHUNKS,
        usage: Promise.resolve({}),
        finishReason: Promise.resolve('stop'),
        steps: Promise.resolve([]),
      }),
    });

    const { summarizeMessageHandlersFactory } = await import(
      './summarize-message'
    );
    const handlers = summarizeMessageHandlersFactory(crowi);
    const terminalHandler = handlers[handlers.length - 1];

    addCustomFunctionToResponse(express);
    const app = express();
    app.use(express.json());
    app.post(
      '/summary',
      (req: Request, _res: Response, next: NextFunction) => {
        Object.assign(req, { user: testUser });
        next();
      },
      generateAddActivityMiddleware(),
      (_req: Request, res: Response, next: NextFunction) => {
        activityIds.push(res.locals.activity._id);
        next();
      },
      terminalHandler,
    );

    await request(app)
      .post('/summary')
      .send({ pageId: page._id.toString() })
      .expect(200);

    const [activityId] = activityIds;
    const rows = await waitForActivityRows({ id: activityId });
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe(SupportedAction.ACTION_PAGE_AI_SUMMARIZE);
    expect(rows[0].userId).toBe(testUser._id.toString());
  });
});

// Req 4.1 / 4.2 against the real viewer-filtered finders: a page the viewer
// cannot see must be indistinguishable from one that does not exist, via
// both lookup paths. The owner's 200 is the control that the forbidden page
// really exists and resolves.
describe('POST /summary — answers a page the viewer cannot see exactly as a missing one', () => {
  const OWNER_USERNAME = 'summarize-message-integ-owner';
  const VIEWER_USERNAME = 'summarize-message-integ-viewer';
  const OWNER_ONLY_PATH = '/summarize-message-integ-owner-only';
  const MISSING_PATH = '/summarize-message-integ-missing';

  const stream = vi.fn(async () => ({
    uiChunks: SUMMARY_CHUNKS,
    usage: Promise.resolve({}),
    finishReason: Promise.resolve('stop'),
    steps: Promise.resolve([]),
  }));
  let crowi: Crowi;
  let app: express.Application;
  let owner: IUserHasId;
  let viewer: IUserHasId;
  let currentUser: IUserHasId;
  let ownerOnlyPageId: string;

  beforeAll(async () => {
    crowi = await getInstance();
    owner = await crowi.models.User.create({
      name: 'Summarize Message Integ Owner',
      username: OWNER_USERNAME,
      email: 'summarize-message-integ-owner@example.com',
    });
    viewer = await crowi.models.User.create({
      name: 'Summarize Message Integ Viewer',
      username: VIEWER_USERNAME,
      email: 'summarize-message-integ-viewer@example.com',
    });
    const Page = mongoose.model<PageDocument, PageModel>('Page');
    const ownerOnlyPage = await Page.create({
      path: OWNER_ONLY_PATH,
      grant: Page.GRANT_OWNER,
      grantedUsers: [owner._id],
      creator: owner._id,
      lastUpdateUser: owner._id,
      revision: new Types.ObjectId(),
    });
    ownerOnlyPageId = ownerOnlyPage._id.toString();

    const { summarizeMessageHandlersFactory } = await import(
      './summarize-message'
    );
    const handlers = summarizeMessageHandlersFactory(crowi);
    addCustomFunctionToResponse(express);
    app = express();
    app.use(express.json());
    app.post(
      '/summary',
      (req: Request, _res: Response, next: NextFunction) => {
        Object.assign(req, { user: currentUser });
        next();
      },
      handlers[handlers.length - 1],
    );
  }, 120_000);

  beforeEach(() => {
    stream.mockClear();
    mocks.getAgent.mockReturnValue({ stream });
  });

  afterAll(async () => {
    await mongoose.model('Page').deleteMany({ path: OWNER_ONLY_PATH });
    await crowi.models.User.deleteMany({
      username: { $in: [OWNER_USERNAME, VIEWER_USERNAME] },
    });
  });

  it.each([
    {
      by: 'pageId',
      ownerOnly: () => ({ pageId: ownerOnlyPageId }),
      missing: () => ({ pageId: new Types.ObjectId().toString() }),
    },
    {
      by: 'pagePath',
      ownerOnly: () => ({ pagePath: OWNER_ONLY_PATH }),
      missing: () => ({ pagePath: MISSING_PATH }),
    },
  ])('via $by', async ({ ownerOnly, missing }) => {
    currentUser = owner;
    await request(app).post('/summary').send(ownerOnly()).expect(200);
    stream.mockClear();

    currentUser = viewer;
    const forbiddenResponse = await request(app)
      .post('/summary')
      .send(ownerOnly());
    const missingResponse = await request(app).post('/summary').send(missing());

    expect(forbiddenResponse.status).toBe(404);
    expect(missingResponse.status).toBe(404);
    expect(forbiddenResponse.body).toEqual(missingResponse.body);
    expect(forbiddenResponse.headers['content-type']).not.toMatch(
      /text\/event-stream/,
    );
    expect(stream).not.toHaveBeenCalled();
  });
});

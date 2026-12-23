// Drives the real delete-thread middleware chain against MongoDB, replacing
// only the thread store (a mocked Memory) and, for the failure cases, one
// cleanup function of the change-proposal-ai barrel.
import type { IUserHasId } from '@growi/core';
import type { Memory } from '@mastra/memory';
import express from 'express';
import mongoose, { type HydratedDocument } from 'mongoose';
import request from 'supertest';
import { v7 as uuid } from 'uuid';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import { recordReads, startLedger } from '~/features/change-proposal-ai/server';
import type Crowi from '~/server/crowi';
import { UserStatus } from '~/server/models/user/conts';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { prisma } from '~/utils/prisma';

import { deleteThreadHandlersFactory } from './delete-thread';

const { memoryHolder, failures } = vi.hoisted(() => ({
  memoryHolder: { current: undefined as unknown as Memory },
  failures: { deleteLedger: false, markThreadDeleted: false },
}));

vi.mock('../services/mastra-modules', () => ({
  mastra: {
    getAgent: () => ({ getMemory: async () => memoryHolder.current }),
  },
}));
vi.mock('~/features/change-proposal-ai/server', async (importActual) => {
  const actual =
    await importActual<typeof import('~/features/change-proposal-ai/server')>();
  return {
    ...actual,
    deleteLedger: (threadId: string) =>
      failures.deleteLedger
        ? Promise.reject(new Error('deleteLedger failed'))
        : actual.deleteLedger(threadId),
    markThreadDeleted: (threadId: string, at: Date) =>
      failures.markThreadDeleted
        ? Promise.reject(new Error('markThreadDeleted failed'))
        : actual.markThreadDeleted(threadId, at),
  };
});

const USERNAME = 'cpAiDeleteThreadUser';
const OTHER_USERNAME = 'cpAiDeleteThreadOther';
const TEST_IP = '10.0.0.202';

describe('DELETE /_api/v3/mastra/thread/:threadId (change proposal cleanup)', () => {
  let crowi: Crowi;
  let app: express.Application;
  let user: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let currentUser: IUserHasId;
  const threadIds: string[] = [];
  const memory = mock<Memory>();

  const newThread = async (
    resourceId: string = user._id.toString(),
  ): Promise<string> => {
    const threadId = uuid();
    threadIds.push(threadId);
    memory.getThreadById.mockResolvedValueOnce({
      id: threadId,
      resourceId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await startLedger({
      threadId,
      requesterId: resourceId,
      threadCreatedAt: new Date(),
      runStartedAt: new Date(),
    });
    await recordReads(threadId, [
      {
        pageId: new mongoose.Types.ObjectId().toString(),
        path: '/x',
        via: 'content',
      },
    ]);
    return threadId;
  };

  const createRecord = (threadId: string) =>
    prisma.changeproposalairecords.createRecord({
      requester: user._id.toString(),
      threadId,
      runId: `run-${uuid()}`,
      state: 'proposed',
      proposalId: new mongoose.Types.ObjectId().toString(),
      aiSuggestedOperationKeys: [],
      summary: 'summary',
      modelLabel: 'model-x',
      readPages: [],
    });

  const del = (threadId: string) =>
    request(app)
      .delete(`/_api/v3/mastra/thread/${threadId}`)
      .set('X-Forwarded-For', TEST_IP);

  const findLedger = (threadId: string) =>
    prisma.aichatreadledgers.findFirst({ where: { threadId } });

  const findRecord = (threadId: string) =>
    prisma.changeproposalairecords.findFirst({ where: { threadId } });

  beforeAll(async () => {
    crowi = await getInstance();
    const User = mongoose.model<IUserHasId>('User');
    const create = (name: string) =>
      User.create({
        name,
        username: name,
        email: `${name}@example.com`,
        status: UserStatus.STATUS_ACTIVE,
      });
    user = await create(USERNAME);
    other = await create(OTHER_USERNAME);

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);
    app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use((req: express.Request & { user?: IUserHasId }, res, next) => {
      Object.assign(res, responseHelpers.response);
      req.user = currentUser;
      next();
    });
    app.delete(
      '/_api/v3/mastra/thread/:threadId',
      deleteThreadHandlersFactory(crowi),
    );
  }, 120_000);

  beforeEach(() => {
    currentUser = user;
    failures.deleteLedger = false;
    failures.markThreadDeleted = false;
    memoryHolder.current = memory;
    memory.getThreadById.mockReset();
    memory.deleteThread.mockReset();
    memory.deleteThread.mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await prisma.aichatreadledgers.deleteMany({
      where: { threadId: { in: threadIds } },
    });
    await prisma.changeproposalairecords.deleteMany({
      where: { threadId: { in: threadIds } },
    });
    await mongoose
      .model('User')
      .deleteMany({ username: { $in: [USERNAME, OTHER_USERNAME] } });
  }, 60_000);

  it('deletes the read ledger and marks the AI record after deleting the thread (Req 10.4, 10.5)', async () => {
    const threadId = await newThread();
    await createRecord(threadId);

    const res = await del(threadId);

    expect(res.status).toBe(200);
    expect(res.body).toStrictEqual({ deletedThreadId: threadId });
    expect(await findLedger(threadId)).toBeNull();
    expect((await findRecord(threadId))?.threadDeletedAt).not.toBeNull();
  });

  it.each([
    ['deleteLedger'],
    ['markThreadDeleted'],
  ] as const)('keeps the same successful response when %s fails', async (failing) => {
    const threadId = await newThread();
    await createRecord(threadId);
    failures[failing] = true;

    const res = await del(threadId);

    expect(res.status).toBe(200);
    expect(res.body).toStrictEqual({ deletedThreadId: threadId });
  });

  it('still marks the AI record when deleting the ledger fails', async () => {
    const threadId = await newThread();
    await createRecord(threadId);
    failures.deleteLedger = true;

    await del(threadId);

    expect((await findRecord(threadId))?.threadDeletedAt).not.toBeNull();
  });

  it('runs no cleanup when deleting the thread fails', async () => {
    const threadId = await newThread();
    await createRecord(threadId);
    memory.deleteThread.mockRejectedValueOnce(new Error('store down'));

    const res = await del(threadId);

    expect(res.status).toBe(400);
    expect(await findLedger(threadId)).not.toBeNull();
    expect((await findRecord(threadId))?.threadDeletedAt).toBeNull();
  });

  it('runs no cleanup for a thread owned by someone else', async () => {
    const threadId = await newThread(other._id.toString());
    await createRecord(threadId);

    const res = await del(threadId);

    expect(res.status).toBe(403);
    expect(await findLedger(threadId)).not.toBeNull();
    expect((await findRecord(threadId))?.threadDeletedAt).toBeNull();
  });
});

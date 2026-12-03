import assert from 'node:assert';
import type { IUser } from '@growi/core';
import mongoose, { type HydratedDocument, type Model } from 'mongoose';
import { vi } from 'vitest';

import { getInstance } from '^/test/setup/crowi';

import { PageActionStage, PageActionType } from '~/interfaces/page-operation';
import type Crowi from '~/server/crowi';
import type { PageRenameFinishedEvent } from '~/server/events/page';
import type { PageDocument, PageModel } from '~/server/models/page';
import type { PageOperationModel } from '~/server/models/page-operation';
import { prisma } from '~/utils/prisma';

const BASE = '/rename-finished-event';
const USERNAME = 'rename-finished-event-user';

type ReceivedEvent = {
  readonly event: PageRenameFinishedEvent;
  readonly recordExistedWhenReceived: Promise<boolean>;
};

describe('PageService renameFinished event', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let PageOperation: PageOperationModel;
  let User: Model<IUser>;
  let user: HydratedDocument<IUser>;

  const received: ReceivedEvent[] = [];
  const onRenameFinished = (event: PageRenameFinishedEvent): void => {
    received.push({
      event,
      recordExistedWhenReceived: PageOperation.exists({
        actionType: PageActionType.Rename,
        fromPath: event.fromPath,
        toPath: event.toPath,
      }).then((found) => found != null),
    });
  };
  const receivedFor = (toPath: string): ReceivedEvent[] =>
    received.filter(({ event }) => event.toPath === toPath);

  const createPage = (path: string, parent: unknown): Promise<PageDocument> =>
    Page.create({
      path,
      parent,
      grant: Page.GRANT_PUBLIC,
      creator: user,
      lastUpdateUser: user,
      revision: new mongoose.Types.ObjectId(),
    });

  // Runs renamePage up to the end of its main stage, lets `duringSubStage`
  // touch the Sub-stage record, and then runs the sub stage to its end.
  const renameWithHook = async (
    page: PageDocument,
    newPath: string,
    duringSubStage: (pageOpId: unknown) => Promise<void>,
  ): Promise<void> => {
    const stubbed = vi
      .spyOn(crowi.pageService, 'renameSubOperation')
      .mockReturnValue(Promise.resolve());
    let args: Parameters<typeof crowi.pageService.renameSubOperation>;
    try {
      await crowi.pageService.renamePage(
        page,
        newPath,
        user,
        {},
        {
          ip: '::ffff:127.0.0.1',
          endpoint: '/_api/v3/pages/rename',
        },
      );
      args = stubbed.mock.calls[0];
    } finally {
      stubbed.mockRestore();
    }
    assert(args != null);
    await duringSubStage(args[5]);
    await crowi.pageService.renameSubOperation(...args);
  };

  beforeAll(async () => {
    crowi = await getInstance();
    await crowi.configManager.updateConfig('app:isV5Compatible', true);
    Page = mongoose.model<PageDocument, PageModel>('Page');
    PageOperation = mongoose.model('PageOperation') as PageOperationModel;
    User = mongoose.model('User');

    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: Page.GRANT_PUBLIC });
    }
    user = await User.create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });

    crowi.events.page.on('renameFinished', onRenameFinished);
  });

  afterAll(async () => {
    crowi.events.page.off('renameFinished', onRenameFinished);
    await Page.deleteMany({ path: new RegExp(`^${BASE}(/|$)`) });
    await PageOperation.deleteMany({ fromPath: new RegExp(`^${BASE}(/|$)`) });
    await prisma.pageredirects.deleteMany({
      where: { fromPath: { startsWith: BASE } },
    });
    await User.deleteOne({ _id: user._id });
  });

  it('announces the changed pages once, after the rename record is gone', async () => {
    const root = await Page.findOne({ path: '/' });
    const base = await createPage(BASE, root?._id);
    const from = `${BASE}/normal-from`;
    const to = `${BASE}/normal-to`;
    const target = await createPage(from, base._id);
    const child = await createPage(`${from}/child`, target._id);
    const changedElsewhere = new mongoose.Types.ObjectId();

    await renameWithHook(target, to, async (pageOpId) => {
      await PageOperation.updateOne(
        { _id: pageOpId },
        {
          $addToSet: {
            changedPageIds: { $each: [child._id, changedElsewhere] },
          },
        },
      );
    });

    const events = receivedFor(to);
    expect(events).toHaveLength(1);
    expect(events[0].event.fromPath).toBe(from);
    expect([...events[0].event.changedPageIds].sort()).toEqual(
      [String(child._id), changedElsewhere.toString()].sort(),
    );
    expect(await events[0].recordExistedWhenReceived).toBe(false);
  });

  it('does not announce a rename that held no changed pages', async () => {
    const root = await Page.findOne({ path: '/' });
    const from = `${BASE}/empty-from`;
    const to = `${BASE}/empty-to`;
    const target = await createPage(from, root?._id);
    await createPage(`${from}/child`, target._id);

    await renameWithHook(target, to, async () => {});

    expect(await PageOperation.exists({ toPath: to })).toBeNull();
    expect(receivedFor(to)).toEqual([]);
  });

  it('announces the changed pages of a resumed rename once it finishes', async () => {
    const root = await Page.findOne({ path: '/' });
    const from = `${BASE}/resume-from`;
    const to = `${BASE}/resume-to`;
    // The interrupted run already moved the target; its child is left behind.
    const target = await createPage(to, root?._id);
    const pending = await createPage(`${from}/pending`, target._id);
    const pageOp = await PageOperation.create({
      actionType: PageActionType.Rename,
      actionStage: PageActionStage.Sub,
      fromPath: from,
      toPath: to,
      page: { ...target.toObject(), path: from },
      user: { _id: user._id },
      options: {},
      unprocessableExpiryDate: null,
      changedPageIds: [pending._id],
    });

    await crowi.pageService.resumeRenameSubOperation(target, pageOp);

    await vi.waitFor(
      () => {
        expect(receivedFor(to)).toHaveLength(1);
      },
      { timeout: 4000, interval: 50 },
    );
    const [{ event, recordExistedWhenReceived }] = receivedFor(to);
    expect(event).toEqual({
      fromPath: from,
      toPath: to,
      changedPageIds: [String(pending._id)],
    });
    expect(await recordExistedWhenReceived).toBe(false);
    expect((await Page.findById(pending._id))?.path).toBe(`${to}/pending`);
  });

  it('finishes the rename even when a listener of the event throws', async () => {
    const root = await Page.findOne({ path: '/' });
    const from = `${BASE}/throwing-from`;
    const to = `${BASE}/throwing-to`;
    const target = await createPage(from, root?._id);
    const child = await createPage(`${from}/child`, target._id);
    const throwingListener = (): void => {
      throw new Error('listener failure');
    };
    crowi.events.page.on('renameFinished', throwingListener);

    try {
      await expect(
        renameWithHook(target, to, async (pageOpId) => {
          await PageOperation.updateOne(
            { _id: pageOpId },
            { $addToSet: { changedPageIds: child._id } },
          );
        }),
      ).resolves.toBeUndefined();
    } finally {
      crowi.events.page.off('renameFinished', throwingListener);
    }

    expect(receivedFor(to)).toHaveLength(1);
    expect((await Page.findById(child._id))?.path).toBe(`${to}/child`);
  });
});

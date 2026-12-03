import mongoose from 'mongoose';

import { PageActionStage, PageActionType } from '~/interfaces/page-operation';

import PageOperation from './page-operation';

describe('PageOperation.changedPageIds', () => {
  afterEach(async () => {
    await PageOperation.deleteMany({});
  });

  it('reads a document stored without the field as an empty list', async () => {
    const pageId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    // Inserted through the raw collection to mimic a document written before the field existed.
    const { insertedId } = await mongoose.connection
      .collection('pageoperations')
      .insertOne({
        actionType: PageActionType.Rename,
        actionStage: PageActionStage.Main,
        fromPath: '/before',
        toPath: '/after',
        page: { _id: pageId, path: '/before' },
        user: { _id: userId },
      });

    const found = await PageOperation.findById(insertedId);

    expect(found).not.toBeNull();
    expect(found?.changedPageIds).toEqual([]);
  });

  it('keeps the page ids stored in the field', async () => {
    const changedId = new mongoose.Types.ObjectId();
    const created = await PageOperation.create({
      actionType: PageActionType.Rename,
      actionStage: PageActionStage.Main,
      fromPath: '/before',
      toPath: '/after',
      page: { _id: new mongoose.Types.ObjectId(), path: '/before' },
      user: { _id: new mongoose.Types.ObjectId() },
      changedPageIds: [changedId],
    });

    const found = await PageOperation.findById(created._id).lean();

    expect(found?.changedPageIds).toEqual([changedId]);
  });
});

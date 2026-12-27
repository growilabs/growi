import type { Collection } from 'mongodb';
import { ObjectId } from 'mongodb';
import mongoose from 'mongoose';

import { prisma } from '~/utils/prisma';

describe('remove-unnamed-rules-from-inappnotificationsettings', () => {
  let collection: Collection;
  let migrate: typeof import('./20261210120000-remove-unnamed-rules-from-inappnotificationsettings');
  const userIds: ObjectId[] = [];

  const newUserId = () => {
    const userId = new ObjectId();
    userIds.push(userId);
    return userId;
  };

  const findSettings = (userId: ObjectId) =>
    prisma.inappnotificationsettings.findFirst({
      where: { userId: userId.toString() },
    });

  beforeAll(async () => {
    migrate = await import(
      './20261210120000-remove-unnamed-rules-from-inappnotificationsettings'
    );
    collection = mongoose.connection.collection('inappnotificationsettings');
  });

  afterEach(async () => {
    await collection.deleteMany({ userId: { $in: userIds } });
    userIds.length = 0;
  });

  it('makes settings with a missing or null rule name readable by Prisma, keeping the named rules', async () => {
    const missingNameUser = newUserId();
    const nullNameUser = newUserId();
    // Inserted via the raw driver so that Mongoose does not validate the rules
    await collection.insertMany([
      {
        userId: missingNameUser,
        subscribeRules: [
          { _id: new ObjectId(), isEnabled: true },
          { _id: new ObjectId(), name: 'PAGE_CREATE', isEnabled: true },
        ],
        __v: 0,
      },
      {
        userId: nullNameUser,
        subscribeRules: [{ _id: new ObjectId(), name: null, isEnabled: false }],
        __v: 0,
      },
    ]);
    // The fixture must reproduce the failure, or the test proves nothing
    await expect(findSettings(missingNameUser)).rejects.toThrow(/name/);
    await expect(findSettings(nullNameUser)).rejects.toThrow(/name/);

    await migrate.up();

    expect((await findSettings(missingNameUser))?.subscribeRules).toEqual([
      { name: 'PAGE_CREATE', isEnabled: true },
    ]);
    expect((await findSettings(nullNameUser))?.subscribeRules).toEqual([]);
  });

  it('leaves settings whose rules all have a name untouched', async () => {
    const doc = {
      _id: new ObjectId(),
      userId: newUserId(),
      subscribeRules: [
        { _id: new ObjectId(), name: 'PAGE_CREATE', isEnabled: true },
      ],
      __v: 0,
    };
    await collection.insertOne(doc);

    await migrate.up();

    expect(await collection.findOne({ _id: doc._id })).toEqual(doc);
  });

  it('fails instead of reporting success when a document cannot be cleaned', async () => {
    const userId = newUserId();
    // A non-numeric __v makes the update fail for this document only
    await collection.insertOne({
      userId,
      subscribeRules: [{ isEnabled: true }],
      __v: 'not-a-number',
    });

    await expect(migrate.up()).rejects.toThrow(
      /Failed to remove unnamed rules/,
    );

    expect((await collection.findOne({ userId }))?.subscribeRules).toEqual([
      { isEnabled: true },
    ]);
  });

  it('is idempotent (re-running does not change the cleaned document)', async () => {
    const userId = newUserId();
    await collection.insertOne({
      userId,
      subscribeRules: [{ isEnabled: true }, { name: 'PAGE_CREATE' }],
      __v: 0,
    });

    await migrate.up();
    const first = await collection.findOne({ userId });

    await migrate.up();
    const second = await collection.findOne({ userId });

    expect(second).toEqual(first);
    expect(second?.subscribeRules).toEqual([{ name: 'PAGE_CREATE' }]);
  });
});

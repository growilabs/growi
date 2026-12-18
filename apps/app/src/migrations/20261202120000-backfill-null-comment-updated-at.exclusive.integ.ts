/**
 * Legacy comments are inserted via the raw driver so that Mongoose does not
 * add timestamps.
 *
 * Runs in the `exclusive` project because `up()` backfills every comment whose
 * `updatedAt` is null or missing, which would mutate fixtures other files in a
 * shared database leave behind.
 */
import type { Collection } from 'mongodb';
import { ObjectId } from 'mongodb';
import mongoose from 'mongoose';

import { prisma } from '~/utils/prisma';

describe('20261202120000-backfill-null-comment-updated-at', () => {
  let migrate: typeof import('./20261202120000-backfill-null-comment-updated-at');
  let comments: Collection;
  const commentIds: ObjectId[] = [];
  const createdAt = new Date('2018-06-01T12:34:56Z');

  const insertLegacyComment = async (
    fields: Record<string, unknown>,
  ): Promise<ObjectId> => {
    const id = new ObjectId();
    await comments.insertOne({
      _id: id,
      page: new ObjectId(),
      comment: 'legacy comment',
      commentPosition: -1,
      isInline: false,
      createdAt,
      __v: 0,
      ...fields,
    });
    commentIds.push(id);
    return id;
  };

  const findUpdatedAtViaPrisma = async (id: ObjectId) =>
    (
      await prisma.comments.findUnique({
        where: { id: id.toHexString() },
      })
    )?.updatedAt;

  beforeAll(async () => {
    migrate = await import('./20261202120000-backfill-null-comment-updated-at');
    comments = mongoose.connection.collection('comments');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await comments.deleteMany({ _id: { $in: commentIds } });
    commentIds.length = 0;
  });

  it('makes a comment with no updatedAt readable by Prisma, using its createdAt', async () => {
    const id = await insertLegacyComment({});
    // The fixture must reproduce the failure, or the test proves nothing
    await expect(findUpdatedAtViaPrisma(id)).rejects.toThrow(/updatedAt/);

    await migrate.up();

    expect(await findUpdatedAtViaPrisma(id)).toEqual(createdAt);
  });

  it('fills an updatedAt that holds an explicit null the same way', async () => {
    const id = await insertLegacyComment({ updatedAt: null });
    await expect(findUpdatedAtViaPrisma(id)).rejects.toThrow(/updatedAt/);

    await migrate.up();

    expect(await findUpdatedAtViaPrisma(id)).toEqual(createdAt);
  });

  it('leaves a comment that already has updatedAt untouched', async () => {
    const id = await insertLegacyComment({
      updatedAt: new Date('2019-01-01T00:00:00Z'),
    });
    const before = await comments.findOne({ _id: id });

    await migrate.up();

    expect(await comments.findOne({ _id: id })).toEqual(before);
  });

  it('is idempotent (re-running does not change the backfilled comment)', async () => {
    const id = await insertLegacyComment({});

    await migrate.up();
    const first = await comments.findOne({ _id: id });
    await migrate.up();

    expect(await comments.findOne({ _id: id })).toEqual(first);
  });

  it('fails instead of reporting success when the database reports a write error', async () => {
    vi.spyOn(prisma, '$runCommandRaw').mockResolvedValue({
      ok: 1,
      n: 0,
      nModified: 0,
      writeErrors: [{ index: 0, code: 2, errmsg: 'simulated failure' }],
    });

    await expect(migrate.up()).rejects.toThrow(/comments\.updatedAt/);
  });
});

/**
 * Legacy attachments are inserted via the raw driver so that neither Mongoose
 * nor Prisma validates or defaults `attachmentType`.
 *
 * Runs in the `exclusive` project because `up()` backfills every attachment
 * whose `attachmentType` is null or missing, which would mutate fixtures other
 * files in a shared database leave behind.
 */
import type { Collection } from 'mongodb';
import { ObjectId } from 'mongodb';
import mongoose from 'mongoose';

import { AttachmentType } from '~/server/interfaces/attachment';
import { prisma } from '~/utils/prisma';

describe('20261201120000-backfill-null-attachment-type', () => {
  let migrate: typeof import('./20261201120000-backfill-null-attachment-type');
  let attachments: Collection;
  const attachmentIds: ObjectId[] = [];

  const insertLegacy = async (
    fields: Record<string, unknown>,
  ): Promise<ObjectId> => {
    const id = new ObjectId();
    await attachments.insertOne({
      _id: id,
      fileName: `legacy-${id.toHexString()}`,
      fileFormat: 'image/png',
      fileSize: 1,
      createdAt: new Date('2020-01-01T00:00:00Z'),
      __v: 0,
      ...fields,
    });
    attachmentIds.push(id);
    return id;
  };

  const findTypeViaPrisma = async (id: ObjectId) =>
    (
      await prisma.attachments.findUnique({
        where: { id: id.toHexString() },
      })
    )?.attachmentType;

  beforeAll(async () => {
    migrate = await import('./20261201120000-backfill-null-attachment-type');
    attachments = mongoose.connection.collection('attachments');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await attachments.deleteMany({ _id: { $in: attachmentIds } });
    attachmentIds.length = 0;
  });

  it('makes a page attachment with a null attachmentType readable by Prisma as WIKI_PAGE', async () => {
    const id = await insertLegacy({
      page: new ObjectId(),
      attachmentType: null,
    });
    // The fixture must reproduce the reported failure, or the test proves nothing
    await expect(findTypeViaPrisma(id)).rejects.toThrow(/attachmentType/);

    await migrate.up();

    expect(await findTypeViaPrisma(id)).toBe(AttachmentType.WIKI_PAGE);
  });

  it('makes an attachment with no page and a null attachmentType readable by Prisma as PROFILE_IMAGE', async () => {
    const withNullPage = await insertLegacy({
      page: null,
      attachmentType: null,
    });
    const withoutPageField = await insertLegacy({ attachmentType: null });

    await migrate.up();

    expect(await findTypeViaPrisma(withNullPage)).toBe(
      AttachmentType.PROFILE_IMAGE,
    );
    expect(await findTypeViaPrisma(withoutPageField)).toBe(
      AttachmentType.PROFILE_IMAGE,
    );
  });

  it('also fills an attachmentType field that is missing altogether', async () => {
    const id = await insertLegacy({ page: new ObjectId() });
    await expect(findTypeViaPrisma(id)).rejects.toThrow(/attachmentType/);

    await migrate.up();

    expect(await findTypeViaPrisma(id)).toBe(AttachmentType.WIKI_PAGE);
  });

  it('leaves an attachment that already has an attachmentType untouched', async () => {
    const page = new ObjectId();
    const id = await insertLegacy({
      page,
      attachmentType: AttachmentType.PROFILE_IMAGE,
    });
    const before = await attachments.findOne({ _id: id });

    await migrate.up();

    expect(await attachments.findOne({ _id: id })).toEqual(before);
  });

  it('is idempotent (re-running does not change the backfilled attachment)', async () => {
    const id = await insertLegacy({
      page: new ObjectId(),
      attachmentType: null,
    });

    await migrate.up();
    const first = await attachments.findOne({ _id: id });
    await migrate.up();

    expect(await attachments.findOne({ _id: id })).toEqual(first);
  });

  it('fails instead of reporting success when the database reports a write error', async () => {
    vi.spyOn(prisma, '$runCommandRaw').mockResolvedValue({
      ok: 1,
      n: 0,
      nModified: 0,
      writeErrors: [{ index: 0, code: 2, errmsg: 'simulated failure' }],
    });

    await expect(migrate.up()).rejects.toThrow(/attachmentType/);
  });
});

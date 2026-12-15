import type { EventEmitter } from 'node:events';
import mongoose, { Types } from 'mongoose';
import { mock } from 'vitest-mock-extended';

import type { GrowiArchiveImportOption } from '~/models/admin/growi-archive-import-option';
import type Crowi from '~/server/crowi';
import type UserEvent from '~/server/events/user';
import { ImportService } from '~/server/service/import/import';
import { prisma } from '~/utils/prisma';

import { generateOverwriteParams } from './index';

const { ObjectId } = Types;

describe('importing pagelinks in the export format', () => {
  let importService: ImportService;
  const insertedIds: Types.ObjectId[] = [];

  beforeAll(() => {
    const crowi = mock<Crowi>({
      events: {
        page: mock<EventEmitter>(),
        user: mock<UserEvent>(),
      },
    });
    importService = new ImportService(crowi);
  });

  afterEach(async () => {
    await mongoose.connection
      .collection('pagelinks')
      .deleteMany({ _id: { $in: insertedIds } });
    insertedIds.length = 0;
  });

  it('restores the page references to ObjectId so Prisma finds the rows by page ID, keeping an unresolved target null', async () => {
    const fromPageId = new ObjectId();
    const toPageId = new ObjectId();
    const exported = [
      {
        _id: new ObjectId(),
        fromPage: fromPageId,
        toPath: '/resolved',
        toPage: toPageId,
      },
      {
        _id: new ObjectId(),
        fromPage: fromPageId,
        toPath: '/missing',
        toPage: null,
      },
    ].map((doc) => JSON.parse(JSON.stringify(doc)));
    // sanity: the export shape really is all strings
    expect(typeof exported[0].fromPage).toBe('string');

    const overwriteParams = generateOverwriteParams(
      'pagelinks',
      new ObjectId().toString(),
      {} as GrowiArchiveImportOption,
    );
    const converted = exported.map((doc) =>
      importService.convertDocuments('pagelinks', doc, overwriteParams),
    );
    insertedIds.push(...converted.map((doc) => doc._id));
    await mongoose.connection.collection('pagelinks').insertMany(converted);

    const rows = await prisma.pagelinks.findMany({
      where: { fromPageId: fromPageId.toString() },
      orderBy: { toPath: 'asc' },
    });
    expect(rows.map(({ toPath, toPageId }) => ({ toPath, toPageId }))).toEqual([
      { toPath: '/missing', toPageId: null },
      { toPath: '/resolved', toPageId: toPageId.toString() },
    ]);
  });
});

import type { EventEmitter } from 'events';
import type { Document } from 'mongoose';
import { Types } from 'mongoose';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';
import {
  setupIndependentModels,
  setupModelsDependentOnCrowi,
} from '~/server/crowi/setup-models';
import type UserEvent from '~/server/events/user';

import { constructConvertMap } from './construct-convert-map';
import { ImportService } from './import';

describe('constructConvertMap', () => {
  beforeAll(async () => {
    // PageEvent is a JS file with type 'any' in Crowi interface
    const crowiMock = mock<Crowi>({
      events: {
        page: mock<EventEmitter>(),
        user: mock<UserEvent>(),
      },
    });

    await setupModelsDependentOnCrowi(crowiMock);
    await setupIndependentModels();
  });

  test('should return convert map', () => {
    // arrange

    // act
    const result = constructConvertMap();

    // assert
    expect(result).not.toBeNull();
    expect(Object.keys(result).length).toEqual(38);
    expect(result).toHaveProperty('changeproposals');
  });

  // The archive stores ObjectIds as hex strings, and a collection with no Mongoose model
  // has no schema to cast them back with: only `_id` is cast without one.
  describe('a collection without a Mongoose model', () => {
    const ID = '507f1f77bcf86cd799439011';
    const PAGE_ID = '507f1f77bcf86cd799439012';

    let importService: ImportService;

    beforeAll(async () => {
      importService = new ImportService(mock<Crowi>({ tmpDir: '/tmp' }));
      await importService.preImport();
    });

    // Archive documents are plain JSON objects; convertDocuments is typed for Mongoose ones.
    const convert = (
      collectionName: string,
      document: Record<string, unknown>,
    ) =>
      importService.convertDocuments(
        collectionName,
        document as unknown as Document,
        {},
      ) as unknown as Record<string, unknown>;

    test('gets its pageredirects _id back as an ObjectId', () => {
      const converted = convert('pageredirects', {
        _id: ID,
        fromPath: '/from',
        toPath: '/to',
        __v: 0,
      });

      expect(converted).toEqual({
        _id: new Types.ObjectId(ID),
        fromPath: '/from',
        toPath: '/to',
        __v: 0,
      });
    });

    test('gets its pagelinks page references back as ObjectIds, leaving an unresolved one null', () => {
      const converted = convert('pagelinks', {
        _id: ID,
        fromPage: PAGE_ID,
        toPath: '/missing',
        toPage: null,
      });

      expect(converted).toEqual({
        _id: new Types.ObjectId(ID),
        fromPage: new Types.ObjectId(PAGE_ID),
        toPath: '/missing',
        toPage: null,
      });
    });

    test('leaves a page reference that is not an ObjectId string as it is', () => {
      const converted = convert('pagelinks', {
        _id: ID,
        fromPage: 'twelve chars',
        toPath: '/missing',
      });

      expect(converted.fromPage).toBe('twelve chars');
    });
  });
});

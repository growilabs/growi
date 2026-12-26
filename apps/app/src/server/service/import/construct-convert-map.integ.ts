import type { EventEmitter } from 'events';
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
    expect(Object.keys(result).length).toEqual(37);
    expect(result).toHaveProperty('changeproposals');
  });

  // The archive stores ObjectIds as hex strings. pageredirects has no Mongoose model to
  // cast them back with, and holds no ObjectId other than `_id`, which is cast without one.
  test('gets a pageredirects _id back as an ObjectId without a Mongoose model', async () => {
    const ID = '507f1f77bcf86cd799439011';
    const importService = new ImportService(mock<Crowi>({ tmpDir: '/tmp' }));
    await importService.preImport();

    const archived = JSON.parse(
      JSON.stringify({ _id: ID, fromPath: '/from', toPath: '/to', __v: 0 }),
    );
    const converted = importService.convertDocuments(
      'pageredirects',
      archived,
      {},
    );

    expect(converted).toEqual({
      _id: new Types.ObjectId(ID),
      fromPath: '/from',
      toPath: '/to',
      __v: 0,
    });
  });
});

import type { FindOperators, UnorderedBulkOperation } from 'mongodb';
import { ObjectId } from 'mongodb';
import { mock } from 'vitest-mock-extended';

import { ImportMode } from '~/models/admin/import-mode';
import type Crowi from '~/server/crowi';

import { ImportService } from './import';
import type { ImportSettings } from './import-settings';

const mocks = vi.hoisted(() => {
  return {
    constructConvertMapMock: vi.fn(),
    setupIndependentModelsMock: vi.fn(),
  };
});

vi.mock('~/server/crowi/setup-models', () => ({
  setupIndependentModels: mocks.setupIndependentModelsMock,
}));
vi.mock('./construct-convert-map', () => ({
  constructConvertMap: mocks.constructConvertMapMock,
}));

/**
 * Get private property from ImportService
 */
const getPrivateProperty = <T>(
  importService: ImportService,
  propertyName: string,
): T => {
  return importService[propertyName];
};

describe('ImportService', () => {
  let importService: ImportService;

  beforeAll(async () => {
    const crowiMock = mock<Crowi>({
      growiBridgeService: {
        getFile: vi.fn(),
      },
      tmpDir: '/tmp',
    });

    importService = new ImportService(crowiMock);
  });

  describe('preImport', () => {
    test('should call setupIndependentModels', async () => {
      // arrange
      const convertMapMock = mock();
      mocks.constructConvertMapMock.mockImplementation(() => convertMapMock);

      // act
      await importService.preImport();

      // assert
      expect(mocks.setupIndependentModelsMock).toHaveBeenCalledOnce();
      expect(mocks.constructConvertMapMock).toHaveBeenCalledOnce();
      expect(getPrivateProperty(importService, 'convertMap')).toStrictEqual(
        convertMapMock,
      );
    });
  });

  describe('bulkOperate in upsert mode', () => {
    const upsertSettings: ImportSettings = {
      mode: ImportMode.upsert,
      jsonFileName: 'x.json',
      overwriteParams: {},
    };

    const createBulk = () => {
      const findOperators = mock<FindOperators>();
      findOperators.upsert.mockReturnValue(findOperators);
      const bulk = mock<UnorderedBulkOperation>();
      bulk.find.mockReturnValue(findOperators);
      return { bulk, findOperators };
    };

    test('replaces the page that has the same path', () => {
      const { bulk, findOperators } = createBulk();
      const document = {
        _id: new ObjectId(),
        path: '/foo',
        status: 'published',
      };

      importService.bulkOperate(bulk, 'pages', document, upsertSettings);

      expect(bulk.find).toHaveBeenCalledWith({ path: '/foo' });
      expect(findOperators.replaceOne).toHaveBeenCalledWith(document);
    });

    test('replaces the document that has the same _id in other collections', () => {
      const { bulk, findOperators } = createBulk();
      const _id = new ObjectId();
      const document = { _id, body: 'body' };

      importService.bulkOperate(bulk, 'revisions', document, upsertSettings);

      expect(bulk.find).toHaveBeenCalledWith({ _id });
      expect(findOperators.replaceOne).toHaveBeenCalledWith(document);
    });
  });
});

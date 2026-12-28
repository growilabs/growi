import type { Collection } from 'mongoose';
import mongoose from 'mongoose';
import { mock } from 'vitest-mock-extended';

import type Crowi from '../crowi';
import instanciate, { exportService } from './export';

describe('ExportService.export()', () => {
  beforeEach(() => {
    instanciate(mock<Crowi>({ tmpDir: '/tmp' }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('does not stay marked as running when counting the documents fails', async () => {
    const countFailure = new Error('count failed');
    const collection = mock<Collection>();
    collection.count.mockRejectedValue(countFailure);
    vi.spyOn(mongoose.connection, 'collection').mockReturnValue(collection);
    const service = exportService;
    if (service == null) throw new Error('exportService is not instantiated');

    await expect(service.export(['pages'])).rejects.toBe(countFailure);

    // The next export reaches the count again instead of being refused as a duplicate.
    await expect(service.export(['pages'])).rejects.toBe(countFailure);
  });
});

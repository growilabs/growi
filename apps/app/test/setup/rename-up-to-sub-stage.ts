import assert from 'node:assert';
import { vi } from 'vitest';

import type Crowi from '~/server/crowi';

type PageService = Crowi['pageService'];

/**
 * Runs renamePage through its Main stage only, and returns the arguments that
 * run its Sub stage, so the test decides when and how the Sub stage runs.
 */
export const renameUpToSubStage = async (
  crowi: Crowi,
  page: Parameters<PageService['renamePage']>[0],
  newPath: string,
  user: Parameters<PageService['renamePage']>[2],
): Promise<Parameters<PageService['renameSubOperation']>> => {
  const stubbedSub = vi
    .spyOn(crowi.pageService, 'renameSubOperation')
    .mockReturnValue(Promise.resolve());
  try {
    await crowi.pageService.renamePage(
      page,
      newPath,
      user,
      {},
      { ip: '::ffff:127.0.0.1', endpoint: '/_api/v3/pages/rename' },
    );
    const [args] = stubbedSub.mock.calls;
    assert(args != null);
    return args;
  } finally {
    stubbedSub.mockRestore();
  }
};

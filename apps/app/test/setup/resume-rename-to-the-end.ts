import { vi } from 'vitest';

import type Crowi from '~/server/crowi';

type PageService = Crowi['pageService'];

/**
 * Resumes a rename and resolves once the whole resume has finished.
 * resumeRenameSubOperation returns before it moves the descendants, and the
 * resume recounts the ancestors' descendantCount after it deletes the rename
 * record, so waiting for the record to disappear lets that recount outlive
 * the test file's DB connection.
 */
export const resumeRenameToTheEnd = async (
  crowi: Crowi,
  ...args: Parameters<PageService['resumeRenameSubOperation']>
): Promise<void> => {
  const recounted = Promise.withResolvers<void>();
  const recount = crowi.pageService.updateDescendantCountOfPagesWithPaths.bind(
    crowi.pageService,
  );
  const spy = vi
    .spyOn(crowi.pageService, 'updateDescendantCountOfPagesWithPaths')
    .mockImplementationOnce((...recountArgs) => {
      const running = recount(...recountArgs);
      recounted.resolve(running);
      return running;
    });
  try {
    await crowi.pageService.resumeRenameSubOperation(...args);
    await recounted.promise;
  } finally {
    spy.mockRestore();
  }
};

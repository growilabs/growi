import type { EventEmitter } from 'node:events';
import mongoose from 'mongoose';

import type { PageRenameFinishedEvent } from '~/server/events/page';
import type { PageDocument, PageModel } from '~/server/models/page';
import loggerFactory from '~/utils/logger';

import { resolveRevisionId } from './resolve-revision-id';
import type { DispatchedPage, VaultDispatcher } from './vault-dispatcher';

const logger = loggerFactory(
  'growi:features:growi-vault:service:vault-rename-finished-handler',
);

export type ChangedPage = DispatchedPage & { readonly revision?: unknown };

/** Reads the pages that still exist among the given ids. */
export type FindChangedPages = (
  pageIds: ReadonlyArray<string>,
) => Promise<ReadonlyArray<ChangedPage>>;

const findChangedPagesInDb: FindChangedPages = (pageIds) =>
  mongoose
    .model<PageDocument, PageModel>('Page')
    .find(
      { _id: { $in: pageIds } },
      { path: 1, grant: 1, grantedGroups: 1, grantedUsers: 1, revision: 1 },
    )
    .lean<ChangedPage[]>()
    .exec();

export type VaultRenameFinishedHandler = (
  event: PageRenameFinishedEvent,
) => Promise<void>;

/**
 * Writes the pages held while a rename was running, at the path and revision
 * they have in the DB now. Pages the rename did not hold are already in place
 * through the folder move and are not touched.
 */
export const createVaultRenameFinishedHandler = (
  dispatcher: Pick<VaultDispatcher, 'onPageChanged'>,
  findChangedPages: FindChangedPages = findChangedPagesInDb,
): VaultRenameFinishedHandler => {
  return async ({ fromPath, toPath, changedPageIds }) => {
    const pages = await findChangedPages(changedPageIds);

    const results = await Promise.allSettled(
      pages.map(async (page) => {
        const revisionId = resolveRevisionId(page.revision);
        if (revisionId == null) {
          return false;
        }
        await dispatcher.onPageChanged({ type: 'update', page, revisionId });
        return true;
      }),
    );

    let written = 0;
    results.forEach((result, i) => {
      if (result.status === 'rejected') {
        logger.warn(
          { err: result.reason, pageId: pages[i]._id.toString() },
          'vault-dispatcher: failed to write a page held during a rename',
        );
      } else if (result.value) {
        written++;
      }
    });
    logger.debug(
      { fromPath, toPath, held: changedPageIds.length, written },
      'vault-dispatcher: wrote the pages held during a rename',
    );
  };
};

/**
 * Subscribes the Vault to the end of renames that held pages.
 *
 * @returns a function that removes the subscription.
 */
export const subscribeToRenameFinished = (
  pageEvent: EventEmitter,
  dispatcher: Pick<VaultDispatcher, 'onPageChanged'>,
  findChangedPages?: FindChangedPages,
): (() => void) => {
  const handleRenameFinished = createVaultRenameFinishedHandler(
    dispatcher,
    findChangedPages,
  );
  const onRenameFinished = (event: PageRenameFinishedEvent): void => {
    handleRenameFinished(event).catch((err) => {
      const { fromPath, toPath, changedPageIds } = event;
      logger.warn(
        { err, fromPath, toPath, changedPageIds },
        'vault-dispatcher: error handling renameFinished event',
      );
    });
  };
  pageEvent.on('renameFinished', onRenameFinished);
  return () => {
    pageEvent.off('renameFinished', onRenameFinished);
  };
};

import type { EventEmitter } from 'node:events';
import type { Namespace } from '@growi/core/dist/interfaces/vault';
import { convertToNewAffiliationPath } from '@growi/core/dist/utils/page-path-utils';

import type { PageUpdateManyEventExtras } from '~/server/events/page';
import loggerFactory from '~/utils/logger';

import { resolveRevisionId } from './resolve-revision-id';
import type { DispatchedPage, VaultDispatcher } from './vault-dispatcher';
import type { VaultNamespaceMapper } from './vault-namespace-mapper';

const logger = loggerFactory(
  'growi:features:growi-vault:service:vault-descendants-rename-handler',
);

export type RenamedDescendant = DispatchedPage & {
  readonly revision?: unknown;
  readonly isEmpty?: boolean;
};

export type VaultDescendantsRenameHandler = (
  pages: ReadonlyArray<RenamedDescendant>,
  extras?: PageUpdateManyEventExtras,
) => Promise<void>;

/**
 * Builds the subscriber for the page 'updateMany' event, which PageService
 * emits for each batch of renamed descendants.
 *
 * A 'subtree' rename moves the old directory in every namespace that holds a
 * descendant; the dispatcher moves each namespace once per operation, in the
 * first batch that contains it. A 'listed-pages' rename only relocates the
 * pages in the event, one by one.
 */
export const createVaultDescendantsRenameHandler = (
  dispatcher: Pick<VaultDispatcher, 'onPageRenamed' | 'onBulkOperation'>,
  namespaceMapper: Pick<VaultNamespaceMapper, 'computePageNamespaces'>,
): VaultDescendantsRenameHandler => {
  const warnOnFailure = (dispatch: Promise<void>): Promise<void> =>
    dispatch.catch((err) => {
      logger.warn({ err }, 'vault-dispatcher: error handling updateMany entry');
    });

  return async (pages, extras) => {
    if (extras == null) {
      logger.debug(
        'vault-dispatcher: skipping updateMany without rename extras',
      );
      return;
    }
    const { oldPagePathPrefix, newPagePathPrefix } = extras;

    if (extras.scope === 'listed-pages') {
      // An empty page has no file in the Vault, and its old path may now be
      // another page's (the renamed page itself, when renamed onto it).
      const pagesWithFiles = pages.filter((page) => page.isEmpty !== true);
      await Promise.all(
        pagesWithFiles.map((page) =>
          warnOnFailure(
            dispatcher.onPageRenamed({
              page,
              oldPath: page.path,
              newPath: convertToNewAffiliationPath(
                oldPagePathPrefix,
                newPagePathPrefix,
                page.path,
              ),
              revisionId: resolveRevisionId(page.revision),
            }),
          ),
        ),
      );
      return;
    }

    const namespaces = new Set<Namespace>(
      pages.flatMap(
        (page) => namespaceMapper.computePageNamespaces(page).current,
      ),
    );
    if (namespaces.size === 0) return;

    // Called before any await: PageService emits 'renameDescendantsSettled'
    // right after the last batch, and the dispatcher must have seen it by then.
    await warnOnFailure(
      dispatcher.onBulkOperation({
        type: 'rename-prefix',
        namespaces: Array.from(namespaces),
        oldPrefix: oldPagePathPrefix,
        newPrefix: newPagePathPrefix,
        operation: extras.operation,
      }),
    );
  };
};

/**
 * Subscribes the Vault to the descendant renames PageService announces.
 *
 * @returns a function that removes the subscription.
 */
export const subscribeToDescendantsRename = (
  pageEvent: EventEmitter,
  dispatcher: Pick<
    VaultDispatcher,
    'onPageRenamed' | 'onBulkOperation' | 'onRenameSettled'
  >,
  namespaceMapper: Pick<VaultNamespaceMapper, 'computePageNamespaces'>,
): (() => void) => {
  const handleDescendantsRenamed = createVaultDescendantsRenameHandler(
    dispatcher,
    namespaceMapper,
  );
  const onUpdateMany = (
    pages: ReadonlyArray<RenamedDescendant> | null | undefined,
    _user: unknown,
    extras?: PageUpdateManyEventExtras,
  ): void => {
    if (!Array.isArray(pages) || pages.length === 0) return;
    handleDescendantsRenamed(pages, extras).catch((err) => {
      logger.warn({ err }, 'vault-dispatcher: error handling updateMany event');
    });
  };
  const onRenameSettled = (operation: object): void => {
    dispatcher.onRenameSettled(operation);
  };
  pageEvent.on('updateMany', onUpdateMany);
  pageEvent.on('renameDescendantsSettled', onRenameSettled);
  return () => {
    pageEvent.off('updateMany', onUpdateMany);
    pageEvent.off('renameDescendantsSettled', onRenameSettled);
  };
};

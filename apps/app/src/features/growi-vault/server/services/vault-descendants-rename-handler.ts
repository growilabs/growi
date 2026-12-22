import type { EventEmitter } from 'node:events';
import type { Namespace } from '@growi/core/dist/interfaces/vault';
import { convertToNewAffiliationPath } from '@growi/core/dist/utils/page-path-utils';

import type { PageUpdateManyEventExtras } from '~/server/events/page';
import loggerFactory from '~/utils/logger';

import type { DispatchedPage, VaultDispatcher } from './vault-dispatcher';
import type { VaultNamespaceMapper } from './vault-namespace-mapper';

const logger = loggerFactory(
  'growi:features:growi-vault:service:vault-descendants-rename-handler',
);

export type RenamedDescendant = DispatchedPage & {
  readonly isEmpty?: boolean;
};

export type VaultDescendantsRenameHandler = (
  pages: ReadonlyArray<RenamedDescendant>,
  extras?: PageUpdateManyEventExtras,
) => Promise<void>;

type DescendantsRenameDispatcher = Pick<
  VaultDispatcher,
  'onPageRenamed' | 'onBulkOperation' | 'onPagesRelocated'
>;

/** True when one prefix lies under the other, e.g. /a -> /a/b or /a/b -> /a. */
const isNestedRename = (oldPrefix: string, newPrefix: string): boolean =>
  newPrefix.startsWith(`${oldPrefix}/`) ||
  oldPrefix.startsWith(`${newPrefix}/`);

/**
 * Builds the subscriber for the page 'updateMany' event, which PageService
 * emits for each batch of renamed descendants. A resumed nested rename is
 * moved page by page: moving its folder again, after the interrupted run
 * already moved it, would nest the directory one level deeper.
 */
export const createVaultDescendantsRenameHandler = (
  dispatcher: DescendantsRenameDispatcher,
  namespaceMapper: Pick<VaultNamespaceMapper, 'computePageNamespaces'>,
): VaultDescendantsRenameHandler => {
  // Entries live only while PageService still references the operation, so
  // the map holds at most the renames currently in progress.
  const namespacesMovedByOperation = new WeakMap<object, Set<Namespace>>();

  const warnOnFailure = (dispatch: Promise<void>): Promise<void> =>
    dispatch.catch((err) => {
      logger.warn({ err }, 'vault-dispatcher: error handling updateMany entry');
    });

  const moveNamespacesNotYetMoved = async (
    pages: ReadonlyArray<RenamedDescendant>,
    operation: object,
    oldPrefix: string,
    newPrefix: string,
  ): Promise<void> => {
    const alreadyMoved =
      namespacesMovedByOperation.get(operation) ?? new Set<Namespace>();
    namespacesMovedByOperation.set(operation, alreadyMoved);

    const namespacesToMove = new Set<Namespace>();
    for (const page of pages) {
      for (const ns of namespaceMapper.computePageNamespaces(page).current) {
        if (!alreadyMoved.has(ns)) namespacesToMove.add(ns);
      }
    }
    if (namespacesToMove.size === 0) return;
    // Recorded before the dispatch is awaited, so a batch arriving meanwhile
    // does not move the same namespace again.
    for (const ns of namespacesToMove) alreadyMoved.add(ns);

    const namespaces = Array.from(namespacesToMove);
    const notMoved = await dispatcher
      .onBulkOperation({
        type: 'rename-prefix',
        namespaces,
        oldPrefix,
        newPrefix,
      })
      .catch((err) => {
        logger.warn(
          { err },
          'vault-dispatcher: error handling updateMany entry',
        );
        return namespaces;
      });
    // A later batch moves them again: only a non-nested move can be applied
    // twice (growi-vault-gateway research.md, Decision 9).
    if (!isNestedRename(oldPrefix, newPrefix)) {
      for (const ns of notMoved) alreadyMoved.delete(ns);
    }
  };

  return async (pages, extras) => {
    if (extras == null) {
      logger.debug(
        'vault-dispatcher: skipping updateMany without rename extras',
      );
      return;
    }
    const { oldPagePathPrefix, newPagePathPrefix } = extras;
    const newPathOf = (page: RenamedDescendant): string =>
      convertToNewAffiliationPath(
        oldPagePathPrefix,
        newPagePathPrefix,
        page.path,
      );

    // An empty page has no file in the Vault, and its old path may now be
    // another page's (the renamed page itself, when renamed onto it).
    const pagesWithFiles = pages.filter((page) => page.isEmpty !== true);

    const movesPageByPage =
      extras.scope === 'listed-pages' ||
      (extras.scope === 'resumed-subtree' &&
        isNestedRename(oldPagePathPrefix, newPagePathPrefix));
    if (movesPageByPage) {
      await Promise.all(
        pagesWithFiles.map((page) =>
          warnOnFailure(
            dispatcher.onPageRenamed({
              page,
              oldPath: page.path,
              newPath: newPathOf(page),
            }),
          ),
        ),
      );
      return;
    }

    await moveNamespacesNotYetMoved(
      pages,
      extras.operation,
      oldPagePathPrefix,
      newPagePathPrefix,
    );
    if (extras.scope !== 'resumed-subtree') return;

    if (pagesWithFiles.length === 0) return;
    await warnOnFailure(
      dispatcher.onPagesRelocated({
        pages: pagesWithFiles.map((page) => ({
          page,
          pagePath: newPathOf(page),
        })),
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
  dispatcher: DescendantsRenameDispatcher,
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
  pageEvent.on('updateMany', onUpdateMany);
  return () => {
    pageEvent.off('updateMany', onUpdateMany);
  };
};

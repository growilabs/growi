import type { EventEmitter } from 'node:events';
import type { IPage } from '@growi/core';

import loggerFactory from '~/utils/logger';

import { resolveRevisionId } from './resolve-revision-id';
import type { DispatchedPage, VaultDispatcher } from './vault-dispatcher';

const logger = loggerFactory(
  'growi:features:growi-vault:service:vault-delete-completely-and-revert-handler',
);

type EmittedPage = DispatchedPage & { readonly revision?: IPage['revision'] };

/**
 * Subscribes the Vault to complete deletions of a page, emitted with the page
 * as it was before the deletion (see growi-vault-gateway design.md, single-page
 * operations).
 *
 * @returns a function that removes the subscription.
 */
export const subscribeToDeleteCompletely = (
  pageEvent: EventEmitter,
  dispatcher: Pick<VaultDispatcher, 'onPageChanged'>,
): (() => void) => {
  const onDeleteCompletely = (page: EmittedPage): void => {
    dispatcher.onPageChanged({ type: 'delete', page }).catch((err) => {
      logger.warn(
        { err },
        'vault-dispatcher: error handling deleteCompletely event',
      );
    });
  };
  pageEvent.on('deleteCompletely', onDeleteCompletely);
  return () => {
    pageEvent.off('deleteCompletely', onDeleteCompletely);
  };
};

/**
 * Subscribes the Vault to pages put back from the trash (see
 * growi-vault-gateway design.md, single-page operations).
 *
 * @returns a function that removes the subscription.
 */
export const subscribeToRevert = (
  pageEvent: EventEmitter,
  dispatcher: Pick<VaultDispatcher, 'onPageChanged'>,
): (() => void) => {
  const onRevert = (
    _trashedPage: unknown,
    revertedPage: EmittedPage | null,
  ): void => {
    if (revertedPage == null) return;
    dispatcher
      .onPageChanged({
        type: 'update',
        page: revertedPage,
        revisionId: resolveRevisionId(revertedPage.revision),
      })
      .catch((err) => {
        logger.warn({ err }, 'vault-dispatcher: error handling revert event');
      });
  };
  pageEvent.on('revert', onRevert);
  return () => {
    pageEvent.off('revert', onRevert);
  };
};

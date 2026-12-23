import EventEmitter from 'node:events';
import type { IPage, IUserHasId } from '@growi/core';

import loggerFactory from '~/utils/logger';

import type Crowi from '../crowi';

const logger = loggerFactory('growi:events:page');

/**
 * Third argument of the 'update' event: the grant state the page had before
 * the update was applied.
 */
export interface PageUpdateEventExtras {
  previousGrant: IPage['grant'];
  previousGrantedGroups: IPage['grantedGroups'];
  previousGrantedUsers: IPage['grantedUsers'];
}

/**
 * Argument of the 'pagesWrittenInBulk' event that PageService emits when it
 * rewrites many pages without emitting a per-page event for each of them.
 * A subscriber has to re-read the pages from the database.
 */
export type PagesWrittenInBulkEvent =
  | {
      /** The pages that were rewritten (a bulk grant change, a group deletion). */
      readonly pageIds: ReadonlyArray<string>;
    }
  | {
      /**
       * The page at this path and every page under it were written (a
       * subtree restore or duplicate). The path is the subtree root's path
       * after the operation, without a trailing slash.
       */
      readonly subtreePath: string;
    };

/**
 * Emits 'pagesWrittenInBulk' after the pages are written. A throwing listener
 * must not fail the page operation that already stored its pages.
 */
export const emitPagesWrittenInBulk = (
  pageEvent: Pick<EventEmitter, 'emit'>,
  event: PagesWrittenInBulkEvent,
): void => {
  try {
    pageEvent.emit('pagesWrittenInBulk', event);
  } catch (err) {
    logger.error({ err }, 'A pagesWrittenInBulk listener threw');
  }
};

/**
 * Must be called before the update touches the page's grant fields: the arrays
 * are copied because the update replaces them on the same document.
 */
export const capturePreviousGrantState = (
  page: Pick<IPage, 'grant' | 'grantedGroups' | 'grantedUsers'>,
): PageUpdateEventExtras => ({
  previousGrant: page.grant,
  previousGrantedGroups: [...(page.grantedGroups ?? [])],
  previousGrantedUsers: [...(page.grantedUsers ?? [])],
});

// 'create' / 'update' come from PageService saves only; Yjs collaborative edits are
// persisted without emitting them.
class PageEvent extends EventEmitter {
  crowi: Crowi;

  constructor(crowi: Crowi) {
    super();
    this.crowi = crowi;
  }

  onCreate(_page: IPage, _user: IUserHasId): void {
    logger.debug('onCreate event fired');
  }

  onUpdate(_page: IPage, _user: IUserHasId): void {
    logger.debug('onUpdate event fired');
  }

  onCreateMany(_pages: IPage[], _user: IUserHasId): void {
    logger.debug('onCreateMany event fired');
  }

  onAddSeenUsers(_pages: IPage[], _user: IUserHasId): void {
    logger.debug('onAddSeenUsers event fired');
  }
}

export default PageEvent;

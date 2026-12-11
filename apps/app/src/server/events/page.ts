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
 * Fourth argument of the 'updateMany' event that PageService emits for every
 * batch of descendants it renames. The pages in the event still carry their
 * pre-rename paths. Both prefixes are page paths without a trailing slash.
 */
export type PageUpdateManyEventExtras =
  | {
      /** Every page on the page tree under oldPagePathPrefix was renamed (v5). */
      readonly scope: 'subtree';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
      /**
       * The same object for every batch of one rename operation, a new one
       * per operation, so subscribers can tell which batches belong together.
       */
      readonly operation: object;
    }
  | {
      /**
       * A v5 rename that was interrupted and is now resumed: the pages in
       * this event are the descendants the interrupted run had not moved yet.
       */
      readonly scope: 'resumed-subtree';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
      /** The same object for every batch of one resume, a new one per resume. */
      readonly operation: object;
    }
  | {
      /**
       * Only the pages in this event were renamed: the v4 process skips the
       * descendants the operating user may not edit.
       */
      readonly scope: 'listed-pages';
      readonly oldPagePathPrefix: string;
      readonly newPagePathPrefix: string;
    };

/**
 * Argument of the 'renameFinished' event that PageService emits once a v5
 * rename (including a resumed one) has removed its PageOperation record, when
 * pages were held on that record while the rename was running.
 */
export interface PageRenameFinishedEvent {
  readonly fromPath: string;
  readonly toPath: string;
  /** Pages held while the rename was running. */
  readonly changedPageIds: ReadonlyArray<string>;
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

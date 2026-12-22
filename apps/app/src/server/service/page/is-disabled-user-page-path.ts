import { escapeStringForMongoRegex } from '@growi/core/dist/utils';
import {
  isUserPage,
  isUsersTopPage,
} from '@growi/core/dist/utils/page-path-utils';

import { configManager } from '~/server/service/config-manager';

/** Root of the pages hidden while the setting is on: `/user` and everything below it. */
export const USER_PAGES_ROOT = '/user';

/**
 * MongoDB filter leaving out the user pages. The pattern is a string because
 * findRaw / aggregateRaw serialize a RegExp instance to `{}`.
 */
export const EXCLUDE_USER_PAGES = {
  path: {
    $not: { $regex: `^${escapeStringForMongoRegex(USER_PAGES_ROOT)}(/|$)` },
  },
};

/** Prisma `where` matching the user pages, for a relation to pages. */
export const USER_PAGES_WHERE = {
  OR: [
    { path: USER_PAGES_ROOT },
    { path: { startsWith: `${USER_PAGES_ROOT}/` } },
  ],
};

/** Whether the admin setting `security:disableUserPages` hides user pages. */
export const areUserPagesDisabled = (): boolean =>
  configManager.getConfig('security:disableUserPages');

/**
 * Whether `path` is `/user` or a page below it while the admin setting
 * `security:disableUserPages` hides user pages.
 */
export const isDisabledUserPagePath = (path: string): boolean =>
  areUserPagesDisabled() && (isUsersTopPage(path) || isUserPage(path));

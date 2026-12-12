import {
  isUserPage,
  isUsersTopPage,
} from '@growi/core/dist/utils/page-path-utils';

import { configManager } from '~/server/service/config-manager';

/** Root of the pages hidden while the setting is on: `/user` and everything below it. */
export const USER_PAGES_ROOT = '/user';

/** Whether the admin setting `security:disableUserPages` hides user pages. */
export const areUserPagesDisabled = (): boolean =>
  configManager.getConfig('security:disableUserPages');

/**
 * Whether `path` is `/user` or a page below it while the admin setting
 * `security:disableUserPages` hides user pages.
 */
export const isDisabledUserPagePath = (path: string): boolean =>
  areUserPagesDisabled() && (isUsersTopPage(path) || isUserPage(path));

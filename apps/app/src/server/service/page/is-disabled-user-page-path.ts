import {
  isUserPage,
  isUsersTopPage,
} from '@growi/core/dist/utils/page-path-utils';

import { configManager } from '~/server/service/config-manager';

/**
 * Whether `path` is `/user` or a page below it while the admin setting
 * `security:disableUserPages` hides user pages. Shared by the read paths and
 * the write guard so they hide the same set of pages.
 */
export const isDisabledUserPagePath = (path: string): boolean =>
  configManager.getConfig('security:disableUserPages') &&
  (isUsersTopPage(path) || isUserPage(path));

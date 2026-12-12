import { escapeStringForMongoRegex } from '@growi/core/dist/utils';

import { configManager } from '~/server/service/config-manager';

import {
  areUserPagesDisabled,
  isDisabledUserPagePath,
  USER_PAGES_ROOT,
} from './is-disabled-user-page-path';

// Same pattern that PageQueryBuilder.addConditionToListByNotMatchPathAndChildren
// sends to MongoDB for the exclusion root.
const excludedByMongoCondition = (path: string): boolean =>
  new RegExp(`^${escapeStringForMongoRegex(USER_PAGES_ROOT)}(/|$)`).test(path);

const PATH_TABLE: ReadonlyArray<readonly [string, boolean]> = [
  ['/user', true],
  ['/user/a', true],
  ['/user/a/b', true],
  ['/users', false],
  ['/user2', false],
  ['/trash/user/a', false],
  ['/', false],
];

describe('disabled user pages definition', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const mockSetting = (enabled: boolean): void => {
    vi.spyOn(configManager, 'getConfig').mockImplementation((key) =>
      key === 'security:disableUserPages' ? enabled : undefined,
    );
  };

  describe('areUserPagesDisabled', () => {
    it.each([true, false])('returns the setting value %s', (enabled) => {
      mockSetting(enabled);
      expect(areUserPagesDisabled()).toBe(enabled);
    });
  });

  describe.each(PATH_TABLE)('path %s', (path, hidden) => {
    it('is hidden by the path check and the MongoDB condition alike when the setting is on', () => {
      mockSetting(true);
      expect(isDisabledUserPagePath(path)).toBe(hidden);
      expect(excludedByMongoCondition(path)).toBe(hidden);
    });

    it('is never hidden by the path check when the setting is off', () => {
      mockSetting(false);
      expect(isDisabledUserPagePath(path)).toBe(false);
    });
  });
});

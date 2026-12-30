import type { IRespondUtil } from '@growi/slack';
import mongoose, { type HydratedDocument } from 'mongoose';
import { mock } from 'vitest-mock-extended';

import type Crowi from '~/server/crowi';
import type { PageDocument } from '~/server/models/page';
import { SlackCommandHandlerError } from '~/server/models/vo/slack-command-handler-error';
import { configManager } from '~/server/service/config-manager';
import type PageService from '~/server/service/page';

import CreatePageService from './create-page-service';

vi.mock('~/server/service/config-manager', () => ({
  configManager: { getConfig: vi.fn() },
}));

vi.mock('../growi-info', () => ({
  growiInfoService: { getSiteUrl: () => 'https://growi.example.com' },
}));

const EXISTING_OWNER = 'slack-create-owner';

describe('CreatePageService.createPageInGrowi', () => {
  let pageService: ReturnType<typeof mock<PageService>>;
  let respondUtil: ReturnType<typeof mock<IRespondUtil>>;
  let createPageService: CreatePageService;
  const user = { _id: new mongoose.Types.ObjectId() };

  const setUserPagesDisabled = (value: boolean) => {
    vi.mocked(configManager.getConfig).mockImplementation((key) =>
      key === 'security:disableUserPages' ? value : undefined,
    );
  };

  const createPageAt = (path: string) =>
    createPageService.createPageInGrowi(
      {},
      path,
      'contents',
      respondUtil,
      user,
    );

  beforeEach(() => {
    pageService = mock<PageService>();
    pageService.create.mockImplementation(async (path) =>
      mock<HydratedDocument<PageDocument>>({
        _id: new mongoose.Types.ObjectId(),
        path,
      }),
    );
    respondUtil = mock<IRespondUtil>();
    createPageService = new CreatePageService(mock<Crowi>({ pageService }));

    // The owner lookup for paths under /user runs against the User model.
    const User = mock<{ isExistUserByUserPagePath(path: string): boolean }>();
    User.isExistUserByUserPagePath.mockImplementation((path) =>
      path.startsWith(`/user/${EXISTING_OWNER}/`),
    );
    vi.spyOn(mongoose, 'model').mockReturnValue(User);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('while user pages are disabled', () => {
    beforeEach(() => {
      setUserPagesDisabled(true);
    });

    it.each([
      '/user',
      `/user/${EXISTING_OWNER}/memo`,
      '/user/slack-create-missing-owner/memo',
    ])('refuses to create %s, telling that user pages are disabled', async (path) => {
      const result = createPageAt(path);

      await expect(result).rejects.toThrow(SlackCommandHandlerError);
      await expect(result).rejects.toThrow('User pages are disabled');
      expect(pageService.create).not.toHaveBeenCalled();
      expect(respondUtil.respond).not.toHaveBeenCalled();
    });

    it('creates a page outside /user', async () => {
      await createPageAt('/users/memo');

      expect(pageService.create).toHaveBeenCalledWith(
        '/users/memo',
        expect.anything(),
        user,
        {},
      );
      expect(respondUtil.respond).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Page has been created' }),
      );
    });
  });

  describe('while user pages are enabled', () => {
    beforeEach(() => {
      setUserPagesDisabled(false);
    });

    it.each([
      `/user/${EXISTING_OWNER}/memo`,
      '/user/slack-create-missing-owner/memo',
    ])('creates %s as before', async (path) => {
      await createPageAt(path);

      expect(pageService.create).toHaveBeenCalledWith(
        path,
        expect.anything(),
        user,
        {},
      );
      expect(respondUtil.respond).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'Page has been created' }),
      );
    });
  });
});

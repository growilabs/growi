import type { IPage } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { PageActionStage, PageActionType } from '~/interfaces/page-operation';
import type Crowi from '~/server/crowi';
import type { PageModel } from '~/server/models/page';
import type {
  IPageOperation,
  PageOperationModel,
} from '~/server/models/page-operation';

describe('PageOperationService at server startup', () => {
  let crowi: Crowi;
  let Page: PageModel;
  let PageOperation: PageOperationModel;
  let user: { _id: mongoose.Types.ObjectId };
  let page: IPage;

  const createRecord = async (
    actionType: PageActionType,
    actionStage: PageActionStage,
    fromPath: string,
    toPath: string,
  ) =>
    PageOperation.create({
      actionType,
      actionStage,
      fromPath,
      toPath,
      page,
      user: { _id: user._id },
    });

  const remainingActionTypes = async (fromPaths: string[]) => {
    const records = await PageOperation.find({ fromPath: { $in: fromPaths } });
    return records.map((r) => `${r.actionType}/${r.actionStage}`).sort();
  };

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<IPage, PageModel>('Page');
    PageOperation = mongoose.model<IPageOperation, PageOperationModel>(
      'PageOperation',
    );

    const User = mongoose.model('User');
    user = await User.create({
      name: 'pageOpStartupUser',
      username: 'pageOpStartupUser',
      email: 'pageOpStartupUser@example.com',
    });
    page = await Page.create({
      path: '/page-op-startup',
      grant: Page.GRANT_PUBLIC,
    });
  });

  afterEach(async () => {
    await PageOperation.deleteMany({ fromPath: /^\/page-op-startup/ });
  });

  it('removes operation records of the other interrupted operations but keeps a duplicate, which the recovery cron takes over', async () => {
    await createRecord(
      PageActionType.Duplicate,
      PageActionStage.Main,
      '/page-op-startup/duplicate',
      '/page-op-startup/duplicate2',
    );
    const discardedTypes = [
      PageActionType.Create,
      PageActionType.Update,
      PageActionType.Delete,
      PageActionType.DeleteCompletely,
      PageActionType.Revert,
      PageActionType.NormalizeParent,
      PageActionType.Rename,
    ];
    await Promise.all(
      discardedTypes.map((actionType) =>
        createRecord(
          actionType,
          PageActionStage.Main,
          `/page-op-startup/${actionType}`,
          `/page-op-startup/${actionType}-moved`,
        ),
      ),
    );
    expect(
      await crowi.pageOperationService.canOperate(
        true,
        '/page-op-startup/duplicate',
        '/page-op-startup/duplicate-moved',
      ),
    ).toBe(false);

    await crowi.setupPageService();

    expect(
      await remainingActionTypes([
        '/page-op-startup/duplicate',
        ...discardedTypes.map((t) => `/page-op-startup/${t}`),
      ]),
    ).toEqual([`${PageActionType.Duplicate}/${PageActionStage.Main}`]);
    expect(
      await crowi.pageOperationService.canOperate(
        true,
        '/page-op-startup/duplicate',
        '/page-op-startup/duplicate-moved',
      ),
    ).toBe(false);
    expect(
      await crowi.pageOperationService.canOperate(
        true,
        `/page-op-startup/${PageActionType.Delete}`,
        `/page-op-startup/${PageActionType.Delete}-moved`,
      ),
    ).toBe(true);
  });

  it('keeps the second half of a rename, which is resumed instead of discarded', async () => {
    await createRecord(
      PageActionType.Rename,
      PageActionStage.Sub,
      '/page-op-startup/rename-sub',
      '/page-op-startup/rename-sub2',
    );

    await crowi.setupPageService();

    expect(await remainingActionTypes(['/page-op-startup/rename-sub'])).toEqual(
      [`${PageActionType.Rename}/${PageActionStage.Sub}`],
    );
  });

  describe('a rename stopped by the restart', () => {
    const HOUR_MS = 60 * 60 * 1000;

    const createSubRecord = (
      actionType: PageActionType,
      fromPath: string,
      unprocessableExpiryDate: Date,
    ) =>
      PageOperation.create({
        actionType,
        actionStage: PageActionStage.Sub,
        fromPath,
        toPath: `${fromPath}-moved`,
        page,
        user: { _id: user._id },
        options: {},
        unprocessableExpiryDate,
      });

    const expiryOf = async (fromPath: string): Promise<number | undefined> =>
      (
        await PageOperation.findOne({ fromPath })
      )?.unprocessableExpiryDate?.getTime();

    it('brings the expiry of an expired rename back to now', async () => {
      await createSubRecord(
        PageActionType.Rename,
        '/page-op-startup/rename-stopped',
        new Date(Date.now() - HOUR_MS),
      );

      const before = Date.now();
      await crowi.setupPageService();
      const after = Date.now();

      const expiry = await expiryOf('/page-op-startup/rename-stopped');
      expect(expiry).toBeGreaterThanOrEqual(before);
      expect(expiry).toBeLessThanOrEqual(after);
    });

    it('leaves a rename whose expiry is still ahead untouched, as another process is running it', async () => {
      const ahead = new Date(Date.now() + HOUR_MS);
      await createSubRecord(
        PageActionType.Rename,
        '/page-op-startup/rename-running',
        ahead,
      );

      await crowi.setupPageService();

      expect(await expiryOf('/page-op-startup/rename-running')).toBe(
        ahead.getTime(),
      );
    });

    it('leaves an expired second-stage record of another operation untouched', async () => {
      const expired = new Date(Date.now() - HOUR_MS);
      await createSubRecord(
        PageActionType.Duplicate,
        '/page-op-startup/duplicate-sub',
        expired,
      );

      await crowi.setupPageService();

      expect(await expiryOf('/page-op-startup/duplicate-sub')).toBe(
        expired.getTime(),
      );
    });
  });
});

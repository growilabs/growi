import type { IUserHasId } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { SupportedAction } from '~/interfaces/activity';
import { buildActivityListWhere } from '~/server/routes/apiv3/build-activity-list-where';
import { prisma } from '~/utils/prisma';

import {
  PageBulkExportFormat,
  PageBulkExportJobStatus,
} from '../../../interfaces/page-bulk-export';
import instantiate, { pageBulkExportJobCronService } from './index';

const USERNAME = 'page-export-result-activity-integ';

describe('activity of the page export result', () => {
  let userId: string;
  const jobIds: string[] = [];

  const finishJobOf = async (ownerId: string): Promise<string> => {
    const job = await prisma.pagebulkexportjobs.create({
      data: {
        userId: ownerId,
        pageId: new mongoose.Types.ObjectId().toString(),
        format: PageBulkExportFormat.md,
        status: PageBulkExportJobStatus.uploading,
      },
    });
    assert(pageBulkExportJobCronService != null);
    await pageBulkExportJobCronService.notifyExportResultAndCleanUp(
      SupportedAction.ACTION_PAGE_BULK_EXPORT_COMPLETED,
      job,
    );
    jobIds.push(job.id);
    return job.id;
  };

  beforeAll(async () => {
    const crowi = await getInstance();
    instantiate(crowi);
    const User = mongoose.model<IUserHasId>('User');
    await User.deleteMany({ username: USERNAME });
    const user = await User.create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
    });
    userId = String(user._id);
  });

  afterAll(async () => {
    await prisma.inappnotifications.deleteMany({
      where: { target: { in: jobIds } },
    });
    await prisma.activities.deleteMany({ where: { target: { in: jobIds } } });
    await prisma.pagebulkexportjobs.deleteMany({
      where: { id: { in: jobIds } },
    });
    await mongoose.model('User').deleteMany({ username: USERNAME });
  });

  it('is found by the name of the user who requested the export', async () => {
    const jobId = await finishJobOf(userId);

    const found = await prisma.activities.findMany({
      where: buildActivityListWhere({
        usernames: [USERNAME],
        actions: undefined,
        startDate: undefined,
        endDate: undefined,
      }),
    });
    expect(found).toEqual([
      expect.objectContaining({
        action: SupportedAction.ACTION_PAGE_BULK_EXPORT_COMPLETED,
        target: jobId,
        userId,
      }),
    ]);
  });

  it('is still recorded when the user no longer exists', async () => {
    const jobId = await finishJobOf(new mongoose.Types.ObjectId().toString());

    expect(
      await prisma.activities.count({
        where: {
          action: SupportedAction.ACTION_PAGE_BULK_EXPORT_COMPLETED,
          target: jobId,
        },
      }),
    ).toBe(1);
  });
});

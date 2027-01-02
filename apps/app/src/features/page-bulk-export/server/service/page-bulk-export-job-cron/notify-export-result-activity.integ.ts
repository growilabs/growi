import type { IUserHasId } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import { SupportedAction } from '~/interfaces/activity';
import { UserStatus } from '~/server/models/user/conts';
import { buildActivityListWhere } from '~/server/routes/apiv3/build-activity-list-where';
import { prisma } from '~/utils/prisma';

import {
  PageBulkExportFormat,
  PageBulkExportJobStatus,
} from '../../../interfaces/page-bulk-export';
import instantiate, { pageBulkExportJobCronService } from './index';

const USERNAME = 'page-export-result-activity-integ';
const DELETED_USERNAME = `deleted_at_${USERNAME}`;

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
    await User.deleteMany({ username: { $in: [USERNAME, DELETED_USERNAME] } });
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
    await mongoose
      .model('User')
      .deleteMany({ username: { $in: [USERNAME, DELETED_USERNAME] } });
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

  // Deleting a user overwrites the name of its document.
  it.each([
    ['was deleted', { status: UserStatus.STATUS_DELETED }],
    ['has no document', null],
  ])('keeps the user id but no name when the user %s', async (_label, attributes) => {
    const requesterId = new mongoose.Types.ObjectId().toString();
    if (attributes != null) {
      await mongoose.model('User').create({
        _id: requesterId,
        name: '',
        username: DELETED_USERNAME,
        email: `${DELETED_USERNAME}@deleted`,
        ...attributes,
      });
    }

    const jobId = await finishJobOf(requesterId);

    expect(
      await prisma.activities.findMany({ where: { target: jobId } }),
    ).toEqual([
      expect.objectContaining({
        action: SupportedAction.ACTION_PAGE_BULK_EXPORT_COMPLETED,
        userId: requesterId,
        snapshot: expect.objectContaining({ username: null }),
      }),
    ]);
  });
});

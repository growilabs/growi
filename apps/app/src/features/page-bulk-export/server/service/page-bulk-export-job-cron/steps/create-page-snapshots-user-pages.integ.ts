/**
 * The page set a bulk export from `/` takes, while security:disableUserPages
 * is toggled. The real snapshot step runs against the real Page model and
 * Prisma; only the cron service it is bound to is a mock, since the step only
 * hands its streams and its outcome back to it.
 */

import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import mongoose, { type HydratedDocument } from 'mongoose';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import { PageBulkExportJobStatus } from '~/features/page-bulk-export/interfaces/page-bulk-export';
import type { pagebulkexportjobs } from '~/generated/prisma/client';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { IPageBulkExportJobCronService } from '..';
import { createPageSnapshotsAsync } from './create-page-snapshots-async';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `bulk-export-user-pages-owner-${WORKER_ID}`;
const OTHER_NAME = `bulk-export-user-pages-other-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const USERS_PAGE_PATH = `/users/${OWNER_NAME}/memo`;
const FORBIDDEN_PATH = `/bulk-export-user-pages-${WORKER_ID}/owner-only`;

const isUnderUserRoot = (path: string): boolean =>
  path === '/user' || path.startsWith('/user/');

describe('createPageSnapshotsAsync from / with security:disableUserPages', () => {
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let rootPageId: string;
  let rootCreatedHere = false;
  const seededIds: string[] = [];
  const jobIds: string[] = [];

  // Runs the step for a fresh job based on `/` and resolves to the paths it
  // took a snapshot of, once its pipeline has finished.
  const exportedPaths = async (): Promise<string[]> => {
    const job: pagebulkexportjobs = await prisma.pagebulkexportjobs.create({
      data: {
        userId: String(owner._id),
        pageId: rootPageId,
        format: 'md',
        status: PageBulkExportJobStatus.initializing,
      },
    });
    jobIds.push(job.id);

    const finished = new Promise<Error | null>((resolve) => {
      const cron = mock<IPageBulkExportJobCronService>({
        pageBatchSize: 100,
        // The step reports the end of its pipeline here, with no error on success.
        handleError: (err) => resolve(err ?? null),
      });
      createPageSnapshotsAsync.call(cron, owner, job);
    });
    expect(await finished).toBeNull();

    const snapshots = await prisma.pagebulkexportpagesnapshots.findMany({
      where: { pageBulkExportJobId: job.id },
      select: { path: true },
    });
    return snapshots.map((snapshot) => snapshot.path);
  };

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    await User.deleteMany({ username: { $in: [OWNER_NAME, OTHER_NAME] } });
    await Page.deleteMany({
      path: { $in: [USER_PAGE_PATH, USERS_PAGE_PATH, FORBIDDEN_PATH] },
    });
    owner = await User.create({
      name: OWNER_NAME,
      username: OWNER_NAME,
      email: `${OWNER_NAME}@example.com`,
    });
    other = await User.create({
      name: OTHER_NAME,
      username: OTHER_NAME,
      email: `${OTHER_NAME}@example.com`,
    });

    const existingRoot = await Page.findOne({ path: '/' });
    if (existingRoot != null) {
      rootPageId = String(existingRoot._id);
    } else {
      const root = await Page.create({
        path: '/',
        grant: PageGrant.GRANT_PUBLIC,
      });
      rootPageId = String(root._id);
      rootCreatedHere = true;
    }

    // The exporter's own public user page and a public page outside /user;
    // the baseline is another user's owner-only page.
    const pages = await Page.insertMany([
      {
        path: USER_PAGE_PATH,
        grant: PageGrant.GRANT_PUBLIC,
        creator: owner._id,
      },
      {
        path: USERS_PAGE_PATH,
        grant: PageGrant.GRANT_PUBLIC,
        creator: owner._id,
      },
      {
        path: FORBIDDEN_PATH,
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [other._id],
        creator: other._id,
      },
    ]);
    seededIds.push(...pages.map((page) => String(page._id)));
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    await prisma.pagebulkexportpagesnapshots.deleteMany({
      where: { pageBulkExportJobId: { in: jobIds } },
    });
    await prisma.pagebulkexportjobs.deleteMany({
      where: { id: { in: jobIds } },
    });
    const ownPageIds = rootCreatedHere ? [...seededIds, rootPageId] : seededIds;
    await Page.deleteMany({ _id: { $in: ownPageIds } });
    await mongoose
      .model('User')
      .deleteMany({ _id: { $in: [owner._id, other._id] } });
  });

  it('takes no user page, as it takes no page the exporter cannot view, while the setting is on', async () => {
    await setUserPagesDisabled(true);

    const paths = await exportedPaths();

    expect(paths.filter(isUnderUserRoot)).toEqual([]);
    expect(paths).not.toContain(FORBIDDEN_PATH);
    expect(paths).toContain(USERS_PAGE_PATH);
  });

  it('takes the user page again once the setting is turned back off', async () => {
    await setUserPagesDisabled(true);
    await setUserPagesDisabled(false);

    expect(await exportedPaths()).toContain(USER_PAGE_PATH);
  });
});

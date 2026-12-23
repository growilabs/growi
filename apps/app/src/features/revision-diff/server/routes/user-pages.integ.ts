/**
 * The revision diff and changes index for a user page while
 * security:disableUserPages is toggled.
 *
 * Unlike diff.integ.ts / changes.integ.ts, the real Page model runs (no spy on
 * findByIdsAndViewer), so the answer comes from the shared viewer condition.
 * Only accessTokenParser / login-required are stubbed to a passthrough.
 */

import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import mongoose, { type HydratedDocument } from 'mongoose';
import request from 'supertest';

import { getInstance } from '^/test/setup/crowi';

import type Crowi from '~/server/crowi';
import type { PageDocument, PageModel } from '~/server/models/page';
import addCustomFunctionToResponse from '~/server/routes/apiv3/response';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import { changesRouteHandlersFactory } from './changes';
import { diffRouteHandlersFactory } from './diff';

const passthrough = (_req: Request, _res: Response, next: NextFunction) =>
  next();

vi.mock('~/server/middlewares/access-token-parser', () => ({
  accessTokenParser: () => passthrough,
}));
vi.mock('~/server/middlewares/login-required', () => ({
  default: () => passthrough,
}));

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const OWNER_NAME = `revision-diff-user-pages-owner-${WORKER_ID}`;
const OTHER_NAME = `revision-diff-user-pages-other-${WORKER_ID}`;
const USER_PAGE_PATH = `/user/${OWNER_NAME}/memo`;
const FORBIDDEN_PATH = `/revision-diff-user-pages-${WORKER_ID}/forbidden`;
const USER_PAGE_BODY = `USER-PAGE-BODY-${WORKER_ID}`;
const FORBIDDEN_BODY = `FORBIDDEN-BODY-${WORKER_ID}`;

interface Target {
  readonly pageId: string;
  readonly revisionId: string;
}

interface DiffResult {
  readonly pageId: string;
  readonly toRevisionId: string;
  readonly status: string;
  readonly diff?: string;
}

interface ChangeEntry {
  readonly pageId: string;
  readonly accessible: boolean;
  readonly path: string | null;
}

describe('revision diff and changes for a user page with security:disableUserPages', () => {
  let crowi: Crowi;
  let app: express.Application;
  let Page: PageModel;
  let owner: HydratedDocument<IUserHasId>;
  let other: HydratedDocument<IUserHasId>;
  let userPage: Target;
  let forbiddenPage: Target;

  const seedPage = async (
    path: string,
    grant: PageGrant,
    creator: HydratedDocument<IUserHasId>,
    body: string,
  ): Promise<Target> => {
    const page = await Page.create({
      path,
      grant,
      grantedUsers: grant === PageGrant.GRANT_OWNER ? [creator._id] : [],
      creator: creator._id,
      lastUpdateUser: creator._id,
    });
    // The owner authors both revisions, so both appear in the owner's changes.
    const revision = await prisma.revisions.create({
      data: {
        pageId: String(page._id),
        body,
        format: 'markdown',
        authorId: String(owner._id),
      },
    });
    return { pageId: String(page._id), revisionId: revision.id };
  };

  // The result for a page carries its own ids; mask them so two results can
  // be compared as a whole.
  const diffResultOf = async (target: Target) => {
    const res = await request(app)
      .post('/_api/v3/revisions/diff')
      .send({
        pairs: [
          {
            pageId: target.pageId,
            fromRevisionId: null,
            toRevisionId: target.revisionId,
          },
        ],
      });
    expect(res.status).toBe(200);
    const [result]: DiffResult[] = res.body.results;
    return { ...result, pageId: '<id>', toRevisionId: '<id>' };
  };

  const changeEntryOf = async (target: Target) => {
    const res = await request(app).get('/_api/v3/revisions/changes');
    expect(res.status).toBe(200);
    const entry = (res.body.changes as ChangeEntry[]).find(
      (c) => c.pageId === target.pageId,
    );
    return {
      ...entry,
      pageId: '<id>',
      toRevisionId: '<id>',
      latestUpdatedAt: '<time>',
    };
  };

  const setUserPagesDisabled = (value: boolean) =>
    configManager.updateConfigs({ 'security:disableUserPages': value });

  beforeAll(async () => {
    crowi = await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    const User = mongoose.model<IUserHasId>('User');

    await User.deleteMany({ username: { $in: [OWNER_NAME, OTHER_NAME] } });
    await Page.deleteMany({ path: { $in: [USER_PAGE_PATH, FORBIDDEN_PATH] } });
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

    // The user page is public and the owner's own, so only the setting can
    // hide it; the baseline is another user's owner-only page.
    userPage = await seedPage(
      USER_PAGE_PATH,
      PageGrant.GRANT_PUBLIC,
      owner,
      USER_PAGE_BODY,
    );
    forbiddenPage = await seedPage(
      FORBIDDEN_PATH,
      PageGrant.GRANT_OWNER,
      other,
      FORBIDDEN_BODY,
    );

    const responseHelpers: { response: Record<string, unknown> } = {
      response: {},
    };
    addCustomFunctionToResponse(responseHelpers);

    app = express();
    app.use(express.json());
    app.use((req: Request & { user?: IUserHasId }, res, next) => {
      Object.assign(res, responseHelpers.response);
      req.user = owner;
      next();
    });
    app.post('/_api/v3/revisions/diff', ...diffRouteHandlersFactory(crowi));
    app.get(
      '/_api/v3/revisions/changes',
      ...changesRouteHandlersFactory(crowi),
    );
  });

  afterEach(async () => {
    await configManager.updateConfigs(
      { 'security:disableUserPages': undefined },
      { removeIfUndefined: true },
    );
  });

  afterAll(async () => {
    const pageIds = [userPage.pageId, forbiddenPage.pageId];
    await prisma.revisions.deleteMany({ where: { pageId: { in: pageIds } } });
    await Page.deleteMany({ _id: { $in: pageIds } });
    await mongoose
      .model('User')
      .deleteMany({ _id: { $in: [owner._id, other._id] } });
  });

  describe('POST /revisions/diff', () => {
    it('answers the owner of a user page as it answers a page they cannot view while the setting is on', async () => {
      await setUserPagesDisabled(true);

      const userPageResult = await diffResultOf(userPage);
      const forbiddenResult = await diffResultOf(forbiddenPage);

      expect(forbiddenResult.status).toBe('forbidden');
      expect(userPageResult).toEqual(forbiddenResult);
      expect(JSON.stringify(userPageResult)).not.toContain(USER_PAGE_BODY);
    });

    it('returns the diff of the user page again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);

      const result = await diffResultOf(userPage);

      expect(result.status).toBe('ok');
      expect(result.diff).toContain(`+${USER_PAGE_BODY}`);
    });
  });

  describe('GET /revisions/changes', () => {
    it('lists the owner edit of a user page like an edit of a page they cannot view while the setting is on', async () => {
      await setUserPagesDisabled(true);

      const userPageEntry = await changeEntryOf(userPage);
      const forbiddenEntry = await changeEntryOf(forbiddenPage);

      expect(forbiddenEntry).toMatchObject({ accessible: false, path: null });
      expect(userPageEntry).toEqual(forbiddenEntry);
    });

    it('shows the path of the user page again once the setting is turned back off', async () => {
      await setUserPagesDisabled(true);
      await setUserPagesDisabled(false);

      expect(await changeEntryOf(userPage)).toMatchObject({
        accessible: true,
        path: USER_PAGE_PATH,
      });
    });
  });
});

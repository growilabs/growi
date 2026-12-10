import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import {
  type CreatableOperationType,
  MAX_TOTAL_BODY_BYTES,
} from '~/features/change-proposal/interfaces';
import type { PageDocument, PageModel } from '~/server/models/page';
import { UserStatus } from '~/server/models/user/conts';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import type { RawOperation } from '../domain';
import { resolveOperations } from './resolve-operations';

const PREFIX = '/cp-ai-resolve-operations-integ';
const USERNAMES = {
  requester: 'cpAiResolveOpsRequester',
  other: 'cpAiResolveOpsOther',
} as const;

const ALL_TYPES: ReadonlySet<CreatableOperationType> = new Set([
  'edit',
  'create',
  'move',
]);

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

describe('resolveOperations', () => {
  let Page: PageModel;
  let requester: IUserHasId;
  let other: IUserHasId;
  let seq = 0;

  type SeededPage = {
    readonly id: string;
    readonly path: string;
    readonly revisionIds: readonly string[];
  };

  // The last body becomes the page's latest revision.
  const seedPageAt = async (
    path: string,
    bodies: readonly string[],
    grant: { grant: number; grantedUsers?: readonly string[] } = {
      grant: PageGrant.GRANT_PUBLIC,
    },
  ): Promise<SeededPage> => {
    const page = await Page.create({ path, ...grant });
    const pageId = page._id.toString();
    const revisionIds: string[] = [];
    for (const body of bodies) {
      // biome-ignore lint/performance/noAwaitInLoops: revisions must be created in order
      const revision = await prisma.revisions.create({
        data: { pageId, body, format: 'markdown' },
      });
      revisionIds.push(revision.id);
    }
    await Page.updateOne({ _id: page._id }, { revision: revisionIds.at(-1) });
    return { id: pageId, path, revisionIds };
  };

  const seedPage = (
    bodies: readonly string[],
    grant?: { grant: number; grantedUsers?: readonly string[] },
  ): Promise<SeededPage> => {
    seq += 1;
    return seedPageAt(`${PREFIX}/page-${seq}`, bodies, grant);
  };

  const resolve = (
    operations: readonly RawOperation[],
    enabledOperationTypes: ReadonlySet<CreatableOperationType> = ALL_TYPES,
  ) => resolveOperations({ operations, requester, enabledOperationTypes });

  const edit = (
    target: { pageId: string } | { path: string },
    oldString: string,
    newString: string,
  ): RawOperation => ({
    type: 'edit',
    target,
    edits: [{ oldString, newString }],
  });

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC });
    }
    const User = mongoose.model<IUserHasId>('User');
    requester = await User.create({
      name: USERNAMES.requester,
      username: USERNAMES.requester,
      email: `${USERNAMES.requester}@example.com`,
      status: UserStatus.STATUS_ACTIVE,
    });
    other = await User.create({
      name: USERNAMES.other,
      username: USERNAMES.other,
      email: `${USERNAMES.other}@example.com`,
      status: UserStatus.STATUS_ACTIVE,
    });
  });

  afterAll(async () => {
    const pages = await Page.find({ path: new RegExp(`^${PREFIX}/`) });
    await prisma.revisions.deleteMany({
      where: { pageId: { in: pages.map((p) => p._id.toString()) } },
    });
    await Page.deleteMany({ _id: { $in: pages.map((p) => p._id) } });
    await mongoose
      .model('User')
      .deleteMany({ username: { $in: Object.values(USERNAMES) } });
  });

  describe('edit', () => {
    it('applies the edits to the latest revision and uses it as the base revision', async () => {
      const page = await seedPage(['old line\n', 'latest line\n']);

      const result = await resolve([
        edit({ pageId: page.id }, 'latest', 'new'),
      ]);

      expect(result).toEqual({
        ok: true,
        operations: [
          {
            type: 'edit',
            page: { id: page.id, path: page.path },
            baseRevisionId: page.revisionIds[1],
            body: 'new line\n',
          },
        ],
        sourceIndexes: [0],
      });
    });

    it('resolves a target given by path', async () => {
      const page = await seedPage(['hello\n']);

      const result = await resolve([edit({ path: page.path }, 'hello', 'hi')]);

      expect(result).toMatchObject({
        ok: true,
        operations: [
          {
            type: 'edit',
            page: { id: page.id, path: page.path },
            body: 'hi\n',
          },
        ],
      });
    });

    it('merges edits of one page given by id and by path, in written order', async () => {
      const page = await seedPage(['a b c\n']);
      const created: RawOperation = {
        type: 'create',
        path: `${PREFIX}/new-page`,
        body: 'created',
      };

      const result = await resolve([
        created,
        edit({ path: page.path }, 'a', 'A'),
        // each edit depends on the one before, so only written order succeeds
        edit({ pageId: page.id }, 'A b', 'A B'),
        edit({ path: page.path }, 'B c', 'B C'),
      ]);

      expect(result).toEqual({
        ok: true,
        operations: [
          { type: 'create', path: `${PREFIX}/new-page`, body: 'created' },
          {
            type: 'edit',
            page: { id: page.id, path: page.path },
            baseRevisionId: page.revisionIds[0],
            body: 'A B C\n',
          },
        ],
        sourceIndexes: [0, 1],
      });
    });

    it('reports an edit failure with the AI operation and its own edit index', async () => {
      const page = await seedPage(['one two\n']);

      const result = await resolve([
        edit({ pageId: page.id }, 'one', '1'),
        edit({ path: page.path }, 'missing', 'x'),
      ]);

      expect(result).toEqual({
        ok: false,
        rejection: {
          code: 'edit-failed',
          operationIndex: 1,
          failure: { kind: 'not-found', editIndex: 0 },
        },
      });
    });

    it('reports a body that would shrink too much at the AI operation index', async () => {
      const body = `${'x'.repeat(400)}\n`;
      const page = await seedPage([body]);

      const result = await resolve([
        { type: 'create', path: `${PREFIX}/shrink-new`, body: 'b' },
        edit({ pageId: page.id }, 'x'.repeat(300), ''),
      ]);

      expect(result).toMatchObject({
        ok: false,
        rejection: { code: 'shrinks-too-much', operationIndex: 1 },
      });
    });
  });

  describe('missing and non-viewable targets', () => {
    const notFoundAt = (operationIndex: number) => ({
      ok: false,
      rejection: { code: 'target-unavailable', operationIndex },
    });

    it('returns the same not-found result for a missing page and a page the requester cannot view', async () => {
      const hidden = await seedPage(['secret\n'], {
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [other._id.toString()],
      });
      const create: RawOperation = {
        type: 'create',
        path: `${PREFIX}/nf-new`,
        body: 'b',
      };

      const results = [
        await resolve([create, edit({ pageId: newObjectId() }, 'a', 'b')]),
        await resolve([create, edit({ pageId: hidden.id }, 'secret', 'x')]),
        await resolve([create, edit({ path: `${PREFIX}/absent` }, 'a', 'b')]),
        await resolve([create, edit({ path: hidden.path }, 'secret', 'x')]),
        await resolve([create, edit({ pageId: 'not-an-object-id' }, 'a', 'b')]),
        await resolve([
          create,
          { type: 'move', target: { pageId: hidden.id }, toPath: '/x' },
        ]),
        await resolve([
          create,
          {
            type: 'move',
            target: { path: `${PREFIX}/absent` },
            toPath: '/x',
          },
        ]),
      ];

      for (const result of results) {
        expect(result).toEqual(notFoundAt(1));
      }
    });
  });

  describe('user pages disabled by the admin', () => {
    const USER_HOME = `/user/${USERNAMES.other}`;
    let userPage: SeededPage;
    let userTop: SeededPage | null = null;

    const setUserPagesDisabled = (value: boolean) =>
      configManager.updateConfigs({ 'security:disableUserPages': value });

    const create: RawOperation = {
      type: 'create',
      path: `${PREFIX}/user-pages-new`,
      body: 'b',
    };

    beforeAll(async () => {
      userPage = await seedPageAt(`${USER_HOME}/memo`, ['private memo\n']);
      if ((await Page.exists({ path: '/user' })) == null) {
        userTop = await seedPageAt('/user', ['user top\n']);
      }
    });

    afterEach(async () => {
      await configManager.updateConfigs(
        { 'security:disableUserPages': undefined },
        { removeIfUndefined: true },
      );
    });

    afterAll(async () => {
      const seeded = [userPage, ...(userTop == null ? [] : [userTop])];
      await prisma.revisions.deleteMany({
        where: { pageId: { in: seeded.map((p) => p.id) } },
      });
      await Page.deleteMany({ _id: { $in: seeded.map((p) => p.id) } });
    });

    // The search text does not match, so only an unresolved page gives target-unavailable
    it.each<[string, () => RawOperation]>([
      [
        'an edit of a user page by id',
        () => edit({ pageId: userPage.id }, 'absent', 'x'),
      ],
      [
        'an edit of a user page by path',
        () => edit({ path: userPage.path }, 'absent', 'x'),
      ],
      [
        'a move of a user page',
        () => ({ type: 'move', target: { path: userPage.path }, toPath: '/x' }),
      ],
      ['an edit of /user', () => edit({ path: '/user' }, 'absent', 'x')],
    ])('treats %s as unavailable, before any edit is tried on its body', async (_, operation) => {
      await setUserPagesDisabled(true);

      const result = await resolve([create, operation()]);

      expect(result).toEqual({
        ok: false,
        rejection: { code: 'target-unavailable', operationIndex: 1 },
      });
    });

    it('resolves a user page while user pages are enabled', async () => {
      await setUserPagesDisabled(false);

      const result = await resolve([
        edit({ path: userPage.path }, 'private', 'shared'),
      ]);

      expect(result).toMatchObject({
        ok: true,
        operations: [
          {
            type: 'edit',
            page: { id: userPage.id, path: userPage.path },
            body: 'shared memo\n',
          },
        ],
      });
    });
  });

  describe('move', () => {
    it('resolves the source page by path', async () => {
      const page = await seedPage(['body\n']);

      const result = await resolve([
        { type: 'move', target: { path: page.path }, toPath: `${PREFIX}/to` },
      ]);

      expect(result).toEqual({
        ok: true,
        operations: [
          {
            type: 'move',
            page: { id: page.id, path: page.path },
            toPath: `${PREFIX}/to`,
          },
        ],
        sourceIndexes: [0],
      });
    });
  });

  describe('refusals', () => {
    it('refuses an operation type that is not enabled, at the AI operation index', async () => {
      const page = await seedPage(['body\n']);

      const result = await resolve(
        [
          edit({ pageId: page.id }, 'body', 'b'),
          edit({ path: page.path }, 'b', 'c'),
          { type: 'create', path: `${PREFIX}/disabled`, body: 'b' },
        ],
        new Set(['edit', 'move']),
      );

      expect(result).toEqual({
        ok: false,
        rejection: { code: 'operation-type-disabled', operationIndex: 2 },
      });
    });

    it('refuses a proposal whose total body exceeds the core limit', async () => {
      const half = 'x'.repeat(MAX_TOTAL_BODY_BYTES / 2);

      const atLimit = await resolve([
        { type: 'create', path: `${PREFIX}/big-1`, body: half },
        { type: 'create', path: `${PREFIX}/big-2`, body: half },
      ]);
      const overLimit = await resolve([
        { type: 'create', path: `${PREFIX}/big-1`, body: half },
        { type: 'create', path: `${PREFIX}/big-2`, body: `${half}x` },
      ]);

      expect(atLimit.ok).toBe(true);
      expect(overLimit).toEqual({
        ok: false,
        rejection: { code: 'body-too-large' },
      });
    });

    it('returns grouping rejections with the AI operation index', async () => {
      const result = await resolve([
        { type: 'create', path: `${PREFIX}/dup`, body: 'a' },
        { type: 'create', path: `${PREFIX}/dup`, body: 'b' },
      ]);

      expect(result).toEqual({
        ok: false,
        rejection: { code: 'duplicate-create-path', operationIndex: 1 },
      });
    });
  });
});

import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '~/server/models/page';
import { UserStatus } from '~/server/models/user/conts';
import { configManager } from '~/server/service/config-manager';
import { prisma } from '~/utils/prisma';

import {
  type CreatableOperationType,
  MAX_TOTAL_BODY_BYTES,
  type PageRef,
  type RawOperationInput,
} from '../../../interfaces';
import { resolveOperationInputs } from './resolve-operation-inputs';

const PREFIX = '/cp-resolve-operation-inputs-integ';
const USERNAME = 'cpResolveOpInputsRequester';
const USER_PAGE_PATH = `/user/${USERNAME}/memo`;

const ALL_TYPES: ReadonlySet<CreatableOperationType> = new Set([
  'edit',
  'create',
  'move',
]);

describe('resolveOperationInputs', () => {
  let Page: PageModel;
  let requester: IUserHasId;
  let seq = 0;

  type SeededPage = {
    readonly id: string;
    readonly path: string;
    readonly revisionId: string;
  };

  const addRevision = async (pageId: string, body: string): Promise<string> => {
    const revision = await prisma.revisions.create({
      data: { pageId, body, format: 'markdown' },
    });
    await Page.updateOne({ _id: pageId }, { revision: revision.id });
    return revision.id;
  };

  const seedPage = async (
    body: string,
    attrs: {
      readonly path?: string;
      readonly grant?: number;
      readonly grantedUsers?: readonly string[];
    } = {},
  ): Promise<SeededPage> => {
    seq += 1;
    const page = await Page.create({
      path: `${PREFIX}/page-${seq}`,
      grant: PageGrant.GRANT_PUBLIC,
      ...attrs,
    });
    const id = page._id.toString();
    return { id, path: page.path, revisionId: await addRevision(id, body) };
  };

  const editOf = (
    target: PageRef,
    oldString: string,
    newString: string,
  ): RawOperationInput => ({
    type: 'edit',
    target,
    edits: [{ oldString, newString }],
  });

  const edit = (
    pageId: string,
    oldString: string,
    newString: string,
  ): RawOperationInput => editOf({ pageId }, oldString, newString);

  const fullEdit = (
    target: PageRef,
    baseRevisionId: string,
    body: string,
  ): RawOperationInput => ({ type: 'edit', target, body, baseRevisionId });

  const create = (name: string, body = 'b'): RawOperationInput => ({
    type: 'create',
    path: `${PREFIX}/${name}`,
    body,
  });

  const resolve = (
    operations: readonly RawOperationInput[],
    enabledOperationTypes: ReadonlySet<CreatableOperationType> = ALL_TYPES,
  ) => resolveOperationInputs({ operations, requester, enabledOperationTypes });

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    requester = await mongoose.model<IUserHasId>('User').create({
      name: USERNAME,
      username: USERNAME,
      email: `${USERNAME}@example.com`,
      status: UserStatus.STATUS_ACTIVE,
    });
  });

  afterAll(async () => {
    const pages = await Page.find({
      $or: [{ path: new RegExp(`^${PREFIX}/`) }, { path: USER_PAGE_PATH }],
    });
    await prisma.revisions.deleteMany({
      where: { pageId: { in: pages.map((p) => p._id.toString()) } },
    });
    await Page.deleteMany({ _id: { $in: pages.map((p) => p._id) } });
    await mongoose.model('User').deleteMany({ username: USERNAME });
  });

  it.each([
    ['shrinks a lot', `${'x'.repeat(1000)}tail`, 'tail'],
    ['becomes empty', 'x'.repeat(1000), ''],
  ])('accepts a body that %s when no body check is given', async (_, body, expected) => {
    const page = await seedPage(body);

    const result = await resolveOperationInputs({
      operations: [edit(page.id, 'x'.repeat(1000), '')],
      requester,
      enabledOperationTypes: ALL_TYPES,
    });

    expect(result).toMatchObject({
      ok: true,
      operations: [
        { type: 'edit', baseRevisionId: page.revisionId, body: expected },
      ],
    });
  });

  it('returns the rejection of the body check, given LF bodies, with the operation index', async () => {
    const accepted = await seedPage('fine\n');
    const refused = await seedPage('one\r\ntwo\rthree\r\n');

    const result = await resolveOperationInputs({
      operations: [
        edit(accepted.id, 'fine', 'good'),
        edit(refused.id, 'one\ntwo', '1\r\n2'),
      ],
      requester,
      enabledOperationTypes: ALL_TYPES,
      checkAssembledBody: (body) =>
        body.base === 'fine\n' ? null : { code: 'refused-by-entry', ...body },
    });

    expect(result).toEqual({
      ok: false,
      rejection: {
        code: 'refused-by-entry',
        operationIndex: 1,
        base: 'one\ntwo\nthree\n',
        result: '1\n2\nthree\n',
      },
    });
  });

  describe('edits given as replacements', () => {
    it('merges the edits of one page given by id and by path, in written order, on the latest body', async () => {
      const page = await seedPage('outdated');
      const latestRevisionId = await addRevision(page.id, 'a b c\n');

      const result = await resolve([
        create('merged-with'),
        editOf({ path: page.path }, 'a', 'A'),
        // each edit depends on the one before, so only written order succeeds
        editOf({ pageId: page.id }, 'A b', 'A B'),
        editOf({ path: page.path }, 'B c', 'B C'),
      ]);

      expect(result).toEqual({
        ok: true,
        operations: [
          create('merged-with'),
          {
            type: 'edit',
            page: { id: page.id, path: page.path },
            baseRevisionId: latestRevisionId,
            body: 'A B C\n',
          },
        ],
        sourceIndexes: [0, 1],
      });
    });

    it('finds a CRLF search text in an LF body', async () => {
      const page = await seedPage('one\ntwo\n');

      const result = await resolve([edit(page.id, 'one\r\ntwo', '1\r\n2')]);

      expect(result).toMatchObject({
        ok: true,
        operations: [{ body: '1\n2\n' }],
      });
    });

    it("reports an ambiguous edit with its count and positions, at the caller's own indexes", async () => {
      const page = await seedPage('head\nfoo one\nfoo two\n');

      const result = await resolve([
        edit(page.id, 'head', 'top'),
        {
          type: 'edit',
          target: { path: page.path },
          edits: [
            { oldString: 'one', newString: '1' },
            { oldString: 'foo', newString: 'bar' },
          ],
        },
      ]);

      expect(result).toMatchObject({
        ok: false,
        rejection: {
          code: 'edit-failed',
          operationIndex: 1,
          failure: {
            kind: 'ambiguous',
            editIndex: 1,
            matchCount: 2,
            occurrences: [
              { line: 2, column: 1, context: 'top\nfoo 1\nfoo two\n' },
              { line: 3, column: 1, context: 'top\nfoo 1\nfoo two\n' },
            ],
          },
        },
      });
    });
  });

  describe('edits given as a full body', () => {
    it.each<[string, (page: SeededPage) => PageRef]>([
      ['id', (page) => ({ pageId: page.id })],
      ['path', (page) => ({ path: page.path })],
    ])('uses the body as is when the base is the current revision, for a page given by %s', async (_, refOf) => {
      const page = await seedPage('old\n');

      const result = await resolve([
        fullEdit(refOf(page), page.revisionId, 'new\r\nbody\r\n'),
      ]);

      expect(result).toEqual({
        ok: true,
        operations: [
          {
            type: 'edit',
            page: { id: page.id, path: page.path },
            baseRevisionId: page.revisionId,
            body: 'new\r\nbody\r\n',
          },
        ],
        sourceIndexes: [0],
      });
    });

    it('refuses a base revision that is no longer the current one', async () => {
      const page = await seedPage('old\n');
      await addRevision(page.id, 'changed by someone\n');

      const result = await resolve([
        create('beside-stale'),
        fullEdit({ pageId: page.id }, page.revisionId, 'new\n'),
      ]);

      expect(result).toEqual({
        ok: false,
        rejection: { code: 'base-revision-changed', operationIndex: 1 },
      });
    });

    it.each<[string, (page: SeededPage) => RawOperationInput[]]>([
      [
        'a full edit followed by a replacement edit',
        (page) => [
          fullEdit({ pageId: page.id }, page.revisionId, 'new\n'),
          editOf({ path: page.path }, 'old', 'x'),
        ],
      ],
      [
        'a replacement edit followed by a full edit',
        (page) => [
          editOf({ path: page.path }, 'old', 'x'),
          fullEdit({ pageId: page.id }, page.revisionId, 'new\n'),
        ],
      ],
      [
        'two full edits',
        (page) => [
          fullEdit({ pageId: page.id }, page.revisionId, 'new\n'),
          fullEdit({ path: page.path }, page.revisionId, 'new\n'),
        ],
      ],
    ])('refuses %s of one page, at the later one', async (_, operationsOf) => {
      const page = await seedPage('old\n');

      const result = await resolve([create('beside'), ...operationsOf(page)]);

      expect(result).toEqual({
        ok: false,
        rejection: { code: 'conflicting-edits', operationIndex: 2 },
      });
    });

    it('accepts a full edit beside a replacement edit of another page', async () => {
      const [a, b] = [await seedPage('a'), await seedPage('b')];

      const result = await resolve([
        fullEdit({ pageId: a.id }, a.revisionId, 'A'),
        edit(b.id, 'b', 'B'),
      ]);

      expect(result).toMatchObject({
        ok: true,
        operations: [{ body: 'A' }, { body: 'B' }],
        sourceIndexes: [0, 1],
      });
    });

    it('reports an unavailable page before conflicting edits, and conflicting edits before a changed base', async () => {
      const page = await seedPage('old\n');
      const absentRevisionId = new mongoose.Types.ObjectId().toString();
      const conflicting = [
        fullEdit({ pageId: page.id }, absentRevisionId, 'new\n'),
        edit(page.id, 'old', 'x'),
      ];

      expect(await resolve(conflicting)).toMatchObject({
        rejection: { code: 'conflicting-edits' },
      });
      expect(
        await resolve([
          ...conflicting,
          editOf({ path: `${PREFIX}/absent` }, 'a', 'b'),
        ]),
      ).toEqual({
        ok: false,
        rejection: { code: 'target-unavailable', operationIndex: 2 },
      });
    });

    it('runs the body check on a full body too, given LF bodies', async () => {
      const page = await seedPage('old\n');

      const result = await resolveOperationInputs({
        operations: [fullEdit({ pageId: page.id }, page.revisionId, 'new\r\n')],
        requester,
        enabledOperationTypes: ALL_TYPES,
        checkAssembledBody: (body) => ({ code: 'refused-by-entry', ...body }),
      });

      expect(result).toEqual({
        ok: false,
        rejection: {
          code: 'refused-by-entry',
          operationIndex: 0,
          base: 'old\n',
          result: 'new\n',
        },
      });
    });
  });

  describe('unavailable targets', () => {
    afterEach(async () => {
      await configManager.updateConfigs(
        { 'security:disableUserPages': undefined },
        { removeIfUndefined: true },
      );
    });

    it('returns one identical result for a missing page, a non-viewable page and a disabled user page', async () => {
      const missing: SeededPage = {
        id: new mongoose.Types.ObjectId().toString(),
        path: `${PREFIX}/absent`,
        revisionId: new mongoose.Types.ObjectId().toString(),
      };
      const hidden = await seedPage('secret', {
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [new mongoose.Types.ObjectId().toString()],
      });
      const userPage = await seedPage('memo', { path: USER_PAGE_PATH });
      const operationsOn = (page: SeededPage): RawOperationInput[] =>
        [{ pageId: page.id }, { path: page.path }].flatMap((target) => [
          // the search text matches nothing, so trying it on a body would show as edit-failed
          editOf(target, 'matches nothing', 'x'),
          fullEdit(target, page.revisionId, 'x'),
          { type: 'move', target, toPath: `${PREFIX}/to` },
        ]);

      // While user pages are enabled the same page resolves, so the setting is what refuses it
      expect(
        await resolve([edit(userPage.id, 'memo', 'shared')]),
      ).toMatchObject({ ok: true });

      await configManager.updateConfigs({ 'security:disableUserPages': true });
      const results = await Promise.all(
        [missing, hidden, userPage]
          .flatMap(operationsOn)
          .map((operation) => resolve([create('beside-na'), operation])),
      );

      expect(results).toHaveLength(18);
      for (const result of results) {
        expect(result).toEqual({
          ok: false,
          rejection: { code: 'target-unavailable', operationIndex: 1 },
        });
      }
    });
  });

  describe('refusals of the whole call', () => {
    it('passes a refused combination through, before looking at the enabled types', async () => {
      const result = await resolve(
        [create('dup'), create('dup')],
        new Set(['edit']),
      );

      expect(result).toEqual({
        ok: false,
        rejection: { code: 'duplicate-create-path', operationIndex: 1 },
      });
    });

    it('refuses a disabled operation type before looking up any page', async () => {
      const result = await resolve(
        [editOf({ path: `${PREFIX}/absent` }, 'a', 'b'), create('disabled')],
        new Set(['edit', 'move']),
      );

      expect(result).toEqual({
        ok: false,
        rejection: { code: 'operation-type-disabled', operationIndex: 1 },
      });
    });

    it('limits the total body size in bytes, over creates and edits together', async () => {
      const page = await seedPage('old');
      // 'あ' is 3 bytes in UTF-8
      const resolveWithTotalOf = (bytes: number) =>
        resolve([
          fullEdit({ pageId: page.id }, page.revisionId, 'あ'),
          create('big', 'x'.repeat(bytes - 3)),
        ]);

      expect(await resolveWithTotalOf(MAX_TOTAL_BODY_BYTES)).toMatchObject({
        ok: true,
      });
      expect(await resolveWithTotalOf(MAX_TOTAL_BODY_BYTES + 1)).toEqual({
        ok: false,
        rejection: { code: 'body-too-large' },
      });
    });

    it('stops at a replaceAll that no longer fits beside the bodies before it', async () => {
      const [growing, failing] = [await seedPage('aaaa'), await seedPage('b')];

      const result = await resolve([
        create('almost-full', 'x'.repeat(MAX_TOTAL_BODY_BYTES - 10)),
        {
          type: 'edit',
          target: { pageId: growing.id },
          edits: [{ oldString: 'a', newString: 'aaa', replaceAll: true }],
        },
        edit(failing.id, 'absent', ''),
      ]);

      expect(result).toEqual({
        ok: false,
        rejection: { code: 'body-too-large' },
      });
    });
  });
});

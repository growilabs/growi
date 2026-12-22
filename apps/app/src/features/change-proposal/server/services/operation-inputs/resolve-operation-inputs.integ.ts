import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '~/server/models/page';
import { UserStatus } from '~/server/models/user/conts';
import { prisma } from '~/utils/prisma';

import type {
  CreatableOperationType,
  RawOperationInput,
} from '../../../interfaces';
import { resolveOperationInputs } from './resolve-operation-inputs';

const PREFIX = '/cp-resolve-operation-inputs-integ';
const USERNAME = 'cpResolveOpInputsRequester';

const ALL_TYPES: ReadonlySet<CreatableOperationType> = new Set([
  'edit',
  'create',
  'move',
]);

describe('resolveOperationInputs', () => {
  let Page: PageModel;
  let requester: IUserHasId;
  let seq = 0;

  const seedPage = async (
    body: string,
  ): Promise<{ readonly id: string; readonly revisionId: string }> => {
    seq += 1;
    const page = await Page.create({
      path: `${PREFIX}/page-${seq}`,
      grant: PageGrant.GRANT_PUBLIC,
    });
    const id = page._id.toString();
    const revision = await prisma.revisions.create({
      data: { pageId: id, body, format: 'markdown' },
    });
    await Page.updateOne({ _id: page._id }, { revision: revision.id });
    return { id, revisionId: revision.id };
  };

  const edit = (
    pageId: string,
    oldString: string,
    newString: string,
  ): RawOperationInput => ({
    type: 'edit',
    target: { pageId },
    edits: [{ oldString, newString }],
  });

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
    const pages = await Page.find({ path: new RegExp(`^${PREFIX}/`) });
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
});

import { PageGrant } from '@growi/core';
import mongoose, { Types } from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import {
  PageActionStage,
  type PageActionStage as PageActionStageType,
  PageActionType,
  type PageActionType as PageActionTypeType,
} from '~/interfaces/page-operation';
import type { PageDocument, PageModel } from '~/server/models/page';
import PageOperation from '~/server/models/page-operation';

import {
  createRenameGate,
  RENAME_STUCK_GRACE_MS,
  type RenameGate,
} from './rename-gate';

const WORKER_ID = process.env.VITEST_WORKER_ID ?? '1';
const P = `/rename-gate-integ-${WORKER_ID}`;
const FROM = `${P}/from`;
const TO = `${P}/to`;

const ONE_MINUTE_MS = 60 * 1000;

describe('RenameGate.admit', () => {
  let Page: PageModel;
  let gate: RenameGate;

  const createPage = async (path: string): Promise<string> => {
    const page = await Page.create({ path, grant: PageGrant.GRANT_PUBLIC });
    return page._id.toString();
  };

  const createRename = async ({
    fromPath = FROM,
    toPath = TO,
    actionType = PageActionType.Rename,
    actionStage = PageActionStage.Sub,
    expiresInMs = 10 * 1000,
  }: {
    fromPath?: string;
    toPath?: string;
    actionType?: PageActionTypeType;
    actionStage?: PageActionStageType;
    expiresInMs?: number;
  } = {}): Promise<Types.ObjectId> => {
    const op = await PageOperation.create({
      actionType,
      actionStage,
      fromPath,
      toPath,
      page: { _id: new Types.ObjectId(), path: fromPath },
      user: { _id: new Types.ObjectId() },
      unprocessableExpiryDate: new Date(Date.now() + expiresInMs),
    });
    return op._id;
  };

  const changedPageIdsOf = async (opId: Types.ObjectId): Promise<string[]> => {
    const op = await PageOperation.findById(opId).lean();
    return (op?.changedPageIds ?? []).map((id) => id.toString());
  };

  beforeAll(async () => {
    await getInstance();
    Page = mongoose.model<PageDocument, PageModel>('Page');
    gate = createRenameGate();
  });

  afterEach(async () => {
    const prefix = new RegExp(`^${P}(/|$)`);
    await PageOperation.deleteMany({ fromPath: prefix });
    await Page.deleteMany({ path: prefix });
  });

  describe('a page in the range of a running rename', () => {
    it('is held and recorded when it sits under the old path', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename();

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({
        kind: 'held',
        pagePath: `${FROM}/child`,
        renames: [{ fromPath: FROM, toPath: TO }],
      });
      expect(await changedPageIdsOf(opId)).toEqual([pageId]);
    });

    it('is held and recorded when it already sits under the new path', async () => {
      const pageId = await createPage(`${TO}/deep/child`);
      const opId = await createRename();

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({
        kind: 'held',
        pagePath: `${TO}/deep/child`,
        renames: [{ fromPath: FROM, toPath: TO }],
      });
      expect(await changedPageIdsOf(opId)).toEqual([pageId]);
    });

    it('stays held when admitted twice, and is recorded only once', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename();

      await gate.admit(pageId);
      const second = await gate.admit(pageId);

      expect(second.kind).toBe('held');
      expect(await changedPageIdsOf(opId)).toEqual([pageId]);
    });

    it('is held while the expiry has passed by less than the grace', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename({
        expiresInMs: -(RENAME_STUCK_GRACE_MS - ONE_MINUTE_MS),
      });

      const admission = await gate.admit(pageId);

      expect(admission.kind).toBe('held');
      expect(await changedPageIdsOf(opId)).toEqual([pageId]);
    });

    it('is held by every running rename whose range contains it', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const outerId = await createRename({ fromPath: P, toPath: '/elsewhere' });
      const innerId = await createRename();

      const admission = await gate.admit(pageId);

      expect(admission.kind).toBe('held');
      expect(admission.kind === 'held' && admission.renames).toEqual(
        expect.arrayContaining([
          { fromPath: P, toPath: '/elsewhere' },
          { fromPath: FROM, toPath: TO },
        ]),
      );
      expect(await changedPageIdsOf(outerId)).toEqual([pageId]);
      expect(await changedPageIdsOf(innerId)).toEqual([pageId]);
    });
  });

  describe('a page that is written at its current path', () => {
    it('is written when the rename expired longer ago than the grace', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename({
        expiresInMs: -(RENAME_STUCK_GRACE_MS + ONE_MINUTE_MS),
      });

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({ kind: 'write', pagePath: `${FROM}/child` });
      expect(await changedPageIdsOf(opId)).toEqual([]);
    });

    it('is written when the rename is still in its Main stage', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename({ actionStage: PageActionStage.Main });

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({ kind: 'write', pagePath: `${FROM}/child` });
      expect(await changedPageIdsOf(opId)).toEqual([]);
    });

    it('is written when the running operation is not a rename', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename({
        actionType: PageActionType.Duplicate,
      });

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({ kind: 'write', pagePath: `${FROM}/child` });
      expect(await changedPageIdsOf(opId)).toEqual([]);
    });

    it('is written when it is outside the range', async () => {
      const rootId = await createPage(FROM);
      const prefixSiblingId = await createPage(`${FROM}-x/child`);
      const unrelatedId = await createPage(`${P}/other/child`);
      const opId = await createRename();

      expect(await gate.admit(rootId)).toEqual({
        kind: 'write',
        pagePath: FROM,
      });
      expect(await gate.admit(prefixSiblingId)).toEqual({
        kind: 'write',
        pagePath: `${FROM}-x/child`,
      });
      expect(await gate.admit(unrelatedId)).toEqual({
        kind: 'write',
        pagePath: `${P}/other/child`,
      });
      expect(await changedPageIdsOf(opId)).toEqual([]);
    });
  });

  describe('a rename that finishes while the page is being admitted', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('is written at the path the page moved to', async () => {
      const pageId = await createPage(`${FROM}/child`);
      const opId = await createRename();

      // Finishes the rename (moves the page, then drops the record) right
      // before the gate tries to record the page on it.
      const originalUpdateOne = PageOperation.updateOne.bind(PageOperation);
      vi.spyOn(PageOperation, 'updateOne').mockImplementationOnce(
        (...args: Parameters<typeof PageOperation.updateOne>) => {
          const query = originalUpdateOne(...args);
          const exec = query.exec.bind(query);
          query.exec = async () => {
            await Page.updateOne({ _id: pageId }, { path: `${TO}/child` });
            await PageOperation.deleteOne({ _id: opId });
            return exec();
          };
          return query;
        },
      );

      const admission = await gate.admit(pageId);

      expect(admission).toEqual({ kind: 'write', pagePath: `${TO}/child` });
    });
  });

  describe('a page that is not in the DB', () => {
    it('is gone for an id no page has', async () => {
      await createRename();

      expect(await gate.admit(new Types.ObjectId().toString())).toEqual({
        kind: 'gone',
      });
    });

    it('is gone for a string that is not a page id', async () => {
      expect(await gate.admit('not-an-object-id')).toEqual({ kind: 'gone' });
    });
  });
});

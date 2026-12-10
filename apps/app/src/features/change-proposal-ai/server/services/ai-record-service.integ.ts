import type { IUserHasId } from '@growi/core';
import { PageGrant } from '@growi/core';
import mongoose from 'mongoose';

import { getInstance } from '^/test/setup/crowi';

import type { PageDocument, PageModel } from '~/server/models/page';
import { prisma } from '~/utils/prisma';

import {
  getAiRecordForRequester,
  markThreadDeleted,
} from './ai-record-service';

const PREFIX = '/cp-ai-record-service-integ';

const newObjectId = (): string => new mongoose.Types.ObjectId().toString();

describe('AiRecordService', () => {
  let User: mongoose.Model<IUserHasId>;
  let Page: PageModel;
  const requesterIds: string[] = [];
  const proposalIds: string[] = [];
  let seq = 0;

  // Real user documents, because the viewer condition reads the user's fields.
  const newUser = async () => {
    seq += 1;
    const user = await User.create({
      name: `cp-ai-record-user-${seq}`,
      username: `cp-ai-record-user-${seq}`,
      email: `cp-ai-record-user-${seq}@example.com`,
    });
    requesterIds.push(user._id.toString());
    return user;
  };

  const createPage = async (fields: {
    grant: number;
    grantedUsers?: string[];
  }): Promise<{ id: string; path: string }> => {
    seq += 1;
    const path = `${PREFIX}/page-${seq}`;
    const page = await Page.create({ path, ...fields });
    return { id: page._id.toString(), path };
  };

  const createProposedRecord = async (
    requester: { _id: { toString(): string } },
    readPages: readonly { pageId: string; path: string }[],
  ) => {
    const proposalId = newObjectId();
    proposalIds.push(proposalId);
    const record = await prisma.changeproposalairecords.createRecord({
      requester: requester._id.toString(),
      threadId: `thread-${newObjectId()}`,
      runId: `run-${newObjectId()}`,
      state: 'proposed',
      proposalId,
      aiSuggestedOperationKeys: [],
      summary: 'summary',
      modelLabel: 'model-x',
      readPages: [...readPages],
    });
    return { proposalId, record };
  };

  beforeAll(async () => {
    await getInstance();
    User = mongoose.model<IUserHasId>('User');
    Page = mongoose.model<PageDocument, PageModel>('Page');
    if ((await Page.findOne({ path: '/' })) == null) {
      await Page.create({ path: '/', grant: PageGrant.GRANT_PUBLIC });
    }
  });

  afterAll(async () => {
    await Page.deleteMany({ path: new RegExp(`^${PREFIX}`) });
    await prisma.changeproposalairecords.deleteMany({
      where: { requester: { in: requesterIds } },
    });
  });

  describe('getAiRecordForRequester', () => {
    it('returns the record to its requester', async () => {
      const requester = await newUser();
      const page = await createPage({ grant: PageGrant.GRANT_PUBLIC });
      const { proposalId, record } = await createProposedRecord(requester, [
        { pageId: page.id, path: page.path },
      ]);

      const result = await getAiRecordForRequester(proposalId, requester);

      expect(result).toEqual({
        ok: true,
        value: {
          proposalId,
          summary: 'summary',
          modelLabel: 'model-x',
          thread: { id: record.threadId, isDeleted: false },
          readPages: [{ id: page.id, path: page.path }],
          createdAt: record.createdAt.toISOString(),
        },
      });
    });

    it('gives a non-requester exactly the same result as for a missing record', async () => {
      const requester = await newUser();
      const { proposalId } = await createProposedRecord(requester, []);

      const asOther = await getAiRecordForRequester(
        proposalId,
        await newUser(),
      );
      const asMissing = await getAiRecordForRequester(newObjectId(), requester);

      expect(asOther).toEqual({ ok: false, error: { code: 'not-found' } });
      expect(asOther).toEqual(asMissing);
    });

    it('gives the same not-found result for a malformed id and for non-proposed records', async () => {
      const requester = await newUser();
      const createDraft = () =>
        prisma.changeproposalairecords.createRecord({
          requester: requester._id.toString(),
          threadId: `thread-${newObjectId()}`,
          runId: `run-${newObjectId()}`,
          state: 'held',
          holdReasons: ['ai-suggested-target'],
          operations: [
            {
              type: 'create',
              path: `${PREFIX}/draft`,
              body: 'body',
              isAiSuggestion: true,
              narrowerReadPageIds: [],
            },
          ],
          summary: 'summary',
          modelLabel: 'model-x',
          readPages: [],
        });
      const held = await createDraft();
      const cancelled = await createDraft();
      await prisma.changeproposalairecords.cancelHeld(
        cancelled._id,
        requester._id.toString(),
        new Date(),
      );
      const expected = { ok: false, error: { code: 'not-found' } };

      expect(
        await getAiRecordForRequester('not-an-objectid', requester),
      ).toEqual(expected);
      expect(await getAiRecordForRequester(held._id, requester)).toEqual(
        expected,
      );
      expect(await getAiRecordForRequester(cancelled._id, requester)).toEqual(
        expected,
      );
    });

    it('omits read pages the requester can no longer view', async () => {
      const requester = await newUser();
      const other = await newUser();
      const visible = await createPage({ grant: PageGrant.GRANT_PUBLIC });
      const own = await createPage({
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [requester._id.toString()],
      });
      const hidden = await createPage({
        grant: PageGrant.GRANT_OWNER,
        grantedUsers: [other._id.toString()],
      });
      const sharedByLink = await createPage({
        grant: PageGrant.GRANT_RESTRICTED,
        grantedUsers: [other._id.toString()],
      });
      const { proposalId } = await createProposedRecord(requester, [
        { pageId: visible.id, path: visible.path },
        { pageId: sharedByLink.id, path: sharedByLink.path },
        { pageId: hidden.id, path: hidden.path },
        { pageId: own.id, path: own.path },
        { pageId: newObjectId(), path: `${PREFIX}/deleted` },
      ]);

      const result = await getAiRecordForRequester(proposalId, requester);

      expect(result.ok && result.value.readPages).toEqual([
        { id: visible.id, path: visible.path },
        { id: sharedByLink.id, path: sharedByLink.path },
        { id: own.id, path: own.path },
      ]);
    });

    it('returns the current path after a page was renamed', async () => {
      const requester = await newUser();
      const page = await createPage({ grant: PageGrant.GRANT_PUBLIC });
      const { proposalId } = await createProposedRecord(requester, [
        { pageId: page.id, path: page.path },
      ]);
      const renamed = `${PREFIX}/renamed-${page.id}`;
      await Page.updateOne({ _id: page.id }, { path: renamed });

      const result = await getAiRecordForRequester(proposalId, requester);

      expect(result.ok && result.value.readPages).toEqual([
        { id: page.id, path: renamed },
      ]);
    });
  });

  describe('markThreadDeleted', () => {
    it('keeps the record and flags its thread as deleted', async () => {
      const requester = await newUser();
      const { proposalId, record } = await createProposedRecord(requester, []);
      const deletedAt = new Date();

      await markThreadDeleted(record.threadId, deletedAt);
      const result = await getAiRecordForRequester(proposalId, requester);

      expect(result.ok && result.value.thread).toEqual({
        id: record.threadId,
        isDeleted: true,
      });
    });
  });
});

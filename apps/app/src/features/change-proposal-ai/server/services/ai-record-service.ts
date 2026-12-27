import type { IUserHasId } from '@growi/core';
import mongoose from 'mongoose';

import type { PageDocument, PageModel } from '~/server/models/page';
import { prisma } from '~/utils/prisma';

import type { AiRecordView } from '../../interfaces';

const pageModel = (): PageModel =>
  mongoose.model<PageDocument, PageModel>('Page');

// A non-requester and a missing record must be indistinguishable (no existence leak).
const NOT_FOUND = {
  ok: false,
  error: { code: 'not-found' },
} as const;

export const getAiRecordForRequester = async (
  proposalId: string,
  viewer: IUserHasId,
): Promise<
  | { readonly ok: true; readonly value: AiRecordView }
  | { readonly ok: false; readonly error: { readonly code: 'not-found' } }
> => {
  const record =
    await prisma.changeproposalairecords.findProposedRecord(proposalId);
  if (record == null || record.requester !== viewer._id.toString()) {
    return NOT_FOUND;
  }

  const pageIds = record.readPages.map((p) => p.pageId);
  const viewable =
    pageIds.length === 0
      ? []
      : await pageModel().findByIdsAndViewer(
          pageIds,
          viewer,
          null,
          false,
          true,
        );
  const currentPathById = new Map(
    viewable.map((page) => [page._id.toString(), page.path]),
  );

  return {
    ok: true,
    value: {
      proposalId,
      summary: record.summary,
      modelLabel: record.modelLabel,
      thread: {
        id: record.threadId,
        isDeleted: record.threadDeletedAt != null,
      },
      readPages: pageIds.flatMap((id) => {
        const path = currentPathById.get(id);
        return path == null ? [] : [{ id, path }];
      }),
      createdAt: record.createdAt.toISOString(),
    },
  };
};

export const markThreadDeleted = (
  threadId: string,
  deletedAt: Date,
): Promise<void> =>
  prisma.changeproposalairecords.markThreadDeleted(threadId, deletedAt);

import { randomUUID } from 'node:crypto';
import { isValidObjectId } from '@growi/core/dist/utils/objectid-utils';

import type { BasedOnRelation } from '~/features/change-proposal/interfaces';
import type { changeproposalairecords } from '~/generated/prisma/client';
import { Prisma } from '~/generated/prisma/client';
import loggerFactory from '~/utils/logger';
import type { prisma } from '~/utils/prisma';

import type { AiRecordState, HoldReason } from '../../interfaces';
import {
  toDraftOperation,
  toMember,
  toOperationRow,
} from './to-draft-operation';
import type {
  ChangeProposalAiRecordDocument,
  CreateRecordInput,
  DraftOperation,
} from './types';

const logger = loggerFactory('growi:features:change-proposal-ai:models');

export const HELD_DRAFT_TTL_SECONDS = 7 * 24 * 60 * 60;
export const CANCELLED_TTL_SECONDS = 24 * 60 * 60;
export const CONFIRM_LEASE_MS = 2 * 60 * 1000;

const STATES: Record<AiRecordState, true> = {
  held: true,
  proposing: true,
  proposed: true,
  cancelled: true,
};
const HOLD_REASONS: Record<HoldReason, true> = {
  'ai-suggested-target': true,
  'narrower-read': true,
  'read-record-incomplete': true,
};
const RELATIONS: Record<BasedOnRelation, true> = {
  'follow-up': true,
  rework: true,
};

// Prisma returns null for an absent optional field; the document omits the key instead.
const optional = <K extends string, V>(
  key: K,
  value: V | null | undefined,
): { [P in K]?: V } =>
  (value == null ? {} : { [key]: value }) as { [P in K]?: V };

const toRecordDocument = (
  row: changeproposalairecords,
): ChangeProposalAiRecordDocument => ({
  _id: row.id,
  requester: row.requester,
  threadId: row.threadId,
  ...optional('threadDeletedAt', row.threadDeletedAt),
  runId: row.runId,
  state: toMember(STATES, row.state, 'state'),
  ...optional('proposalId', row.proposalId),
  summary: row.summary,
  modelLabel: row.modelLabel,
  holdReasons: row.holdReasons.map((r) =>
    toMember(HOLD_REASONS, r, 'hold reason'),
  ),
  operations: row.operations.map(toDraftOperation),
  readPages: row.readPages.map((p) => ({ pageId: p.pageId, path: p.path })),
  aiSuggestedOperationKeys: [...row.aiSuggestedOperationKeys],
  ...(row.basedOn == null
    ? {}
    : {
        basedOn: {
          proposalId: row.basedOn.proposalId,
          relation: toMember(RELATIONS, row.basedOn.relation, 'relation'),
          operationKeys: [...row.basedOn.operationKeys],
        },
      }),
  ...optional('confirmLeaseUntil', row.confirmLeaseUntil),
  ...optional('expiresAt', row.expiresAt),
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

// P2034 is the query engine giving up after repeated write conflicts; the caller did not write.
const runConditionalWrite = async (
  write: () => Promise<{ count: number }>,
): Promise<boolean> => {
  try {
    const { count } = await write();
    return count > 0;
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2034'
    ) {
      logger.warn(
        `Conditional write gave up after write conflicts: ${err.message}`,
      );
      return false;
    }
    throw err;
  }
};

const addSeconds = (at: Date, seconds: number): Date =>
  new Date(at.getTime() + seconds * 1000);

export const extension = Prisma.defineExtension((client) => {
  return client.$extends({
    result: {
      changeproposalairecords: {
        // for backward compatibility with mongoose
        _id: {
          needs: { id: true },
          compute(model) {
            return model.id;
          },
        },
        // for backward compatibility with mongoose
        __v: {
          needs: { v: true },
          compute(model) {
            return model.v;
          },
        },
      },
    },
    model: {
      changeproposalairecords: {
        async createRecord(
          input: CreateRecordInput,
          now: Date = new Date(),
        ): Promise<ChangeProposalAiRecordDocument> {
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          const common = {
            requester: input.requester,
            threadId: input.threadId,
            runId: input.runId,
            state: input.state,
            summary: input.summary,
            modelLabel: input.modelLabel,
            readPages: input.readPages.map((p) => ({ ...p })),
            ...(input.basedOn == null
              ? {}
              : {
                  basedOn: {
                    proposalId: input.basedOn.proposalId,
                    relation: input.basedOn.relation,
                    operationKeys: [...input.basedOn.operationKeys],
                  },
                }),
            createdAt: now,
          };
          if (input.state === 'proposed') {
            const created = await context.create({
              data: {
                ...common,
                proposalId: input.proposalId,
                holdReasons: [],
                aiSuggestedOperationKeys: [...input.aiSuggestedOperationKeys],
              },
            });
            return toRecordDocument(created);
          }
          const operations: DraftOperation[] = input.operations.map((op) => ({
            ...op,
            key: randomUUID(),
          }));
          const created = await context.create({
            data: {
              ...common,
              holdReasons: [...input.holdReasons],
              operations: operations.map(toOperationRow),
              aiSuggestedOperationKeys: operations
                .filter((op) => op.isAiSuggestion)
                .map((op) => op.key),
              expiresAt: addSeconds(now, HELD_DRAFT_TTL_SECONDS),
            },
          });
          return toRecordDocument(created);
        },

        countByRun(runId: string): Promise<number> {
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          return context.count({ where: { runId } });
        },

        async findDraftForRequester(
          id: string,
          requesterId: string,
        ): Promise<ChangeProposalAiRecordDocument | null> {
          if (!isValidObjectId(id) || !isValidObjectId(requesterId)) {
            return null;
          }
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          const row = await context.findFirst({
            where: { id, requester: requesterId },
          });
          return row == null ? null : toRecordDocument(row);
        },

        async findProposedRecord(
          proposalId: string,
        ): Promise<ChangeProposalAiRecordDocument | null> {
          if (!isValidObjectId(proposalId)) {
            return null;
          }
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          const row = await context.findFirst({
            where: { proposalId, state: 'proposed' },
          });
          return row == null ? null : toRecordDocument(row);
        },

        saveNarrowerReads(
          id: string,
          requesterId: string,
          operations: readonly DraftOperation[],
        ): Promise<boolean> {
          if (!isValidObjectId(id) || !isValidObjectId(requesterId)) {
            return Promise.resolve(false);
          }
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          return runConditionalWrite(() =>
            context.updateMany({
              where: { id, requester: requesterId, state: 'held' },
              data: { operations: { set: operations.map(toOperationRow) } },
            }),
          );
        },

        beginConfirm(
          id: string,
          requesterId: string,
          now: Date,
        ): Promise<boolean> {
          if (!isValidObjectId(id) || !isValidObjectId(requesterId)) {
            return Promise.resolve(false);
          }
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          return runConditionalWrite(() =>
            context.updateMany({
              where: {
                id,
                requester: requesterId,
                OR: [
                  { state: 'held', expiresAt: { gt: now } },
                  { state: 'proposing', confirmLeaseUntil: { lt: now } },
                ],
              },
              data: {
                state: 'proposing',
                confirmLeaseUntil: new Date(now.getTime() + CONFIRM_LEASE_MS),
              },
            }),
          );
        },

        async returnToHeld(id: string): Promise<boolean> {
          if (!isValidObjectId(id)) {
            return false;
          }
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          const written = await runConditionalWrite(() =>
            context.updateMany({
              where: { id, state: 'proposing' },
              data: { state: 'held', confirmLeaseUntil: { unset: true } },
            }),
          );
          if (!written) {
            logger.warn(
              `Draft ${id} was no longer proposing when returning it to held`,
            );
          }
          return written;
        },

        // aiSuggestedOperationKeys: keys of the created proposal's operations, replacing the draft keys
        async completeConfirm(
          id: string,
          proposalId: string,
          aiSuggestedOperationKeys: readonly string[],
        ): Promise<boolean> {
          if (!isValidObjectId(id) || !isValidObjectId(proposalId)) {
            return false;
          }
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          const written = await runConditionalWrite(() =>
            context.updateMany({
              where: { id, state: 'proposing' },
              data: {
                state: 'proposed',
                proposalId,
                expiresAt: { unset: true },
                operations: { set: [] },
                aiSuggestedOperationKeys: {
                  set: [...aiSuggestedOperationKeys],
                },
                confirmLeaseUntil: { unset: true },
              },
            }),
          );
          if (!written) {
            logger.warn(
              `Draft ${id} was no longer proposing when recording proposal ${proposalId}`,
            );
          }
          return written;
        },

        cancelHeld(
          id: string,
          requesterId: string,
          now: Date,
        ): Promise<boolean> {
          if (!isValidObjectId(id) || !isValidObjectId(requesterId)) {
            return Promise.resolve(false);
          }
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          return runConditionalWrite(() =>
            context.updateMany({
              where: {
                id,
                requester: requesterId,
                state: 'held',
                expiresAt: { gt: now },
              },
              data: {
                state: 'cancelled',
                expiresAt: addSeconds(now, CANCELLED_TTL_SECONDS),
              },
            }),
          );
        },

        async markThreadDeleted(threadId: string, at: Date): Promise<void> {
          const context =
            Prisma.getExtensionContext<typeof prisma.changeproposalairecords>(
              this,
            );
          await context.updateMany({
            where: { threadId },
            data: { threadDeletedAt: at },
          });
        },
      },
    },
  });
});

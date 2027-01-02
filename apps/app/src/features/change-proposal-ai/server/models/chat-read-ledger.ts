import type { aichatreadledgers } from '~/generated/prisma/client';
import { Prisma } from '~/generated/prisma/client';
import loggerFactory from '~/utils/logger';
import type { prisma } from '~/utils/prisma';

import { toMember } from './to-draft-operation';
import type { ChatReadLedgerDocument, ReadPage, ReadVia } from './types';

const logger = loggerFactory('growi:features:change-proposal-ai:models');

export const MAX_LEDGER_ENTRIES = 2000;
export const LEDGER_APPEND_MAX_ATTEMPTS = 3;

const VIAS: Record<ReadVia, true> = { search: true, content: true };

const toLedgerDocument = (row: aichatreadledgers): ChatReadLedgerDocument => ({
  _id: row.id,
  threadId: row.threadId,
  requester: row.requester,
  isIncomplete: row.isIncomplete,
  entries: row.entries.map((e) => ({
    pageId: e.pageId,
    path: e.path,
    via: toMember(VIAS, e.via, 'read via'),
    firstReadAt: e.firstReadAt,
  })),
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

const isKnownRequestError = (err: unknown, code: string): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === code;

export const extension = Prisma.defineExtension((client) => {
  return client.$extends({
    result: {
      aichatreadledgers: {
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
      aichatreadledgers: {
        async startLedger(args: {
          readonly threadId: string;
          readonly requesterId: string;
          readonly isIncomplete: boolean;
        }): Promise<void> {
          const context =
            Prisma.getExtensionContext<typeof prisma.aichatreadledgers>(this);
          try {
            await context.create({
              data: {
                threadId: args.threadId,
                requester: args.requesterId,
                isIncomplete: args.isIncomplete,
                entries: [],
              },
            });
          } catch (err) {
            // the unique threadId index refused it: the ledger already exists
            if (!isKnownRequestError(err, 'P2002')) {
              throw err;
            }
          }
        },

        async appendLedgerEntries(
          threadId: string,
          entries: readonly (ReadPage & { readonly via: ReadVia })[],
          now: Date = new Date(),
        ): Promise<{ readonly ok: boolean }> {
          const context =
            Prisma.getExtensionContext<typeof prisma.aichatreadledgers>(this);
          for (
            let attempt = 0;
            attempt < LEDGER_APPEND_MAX_ATTEMPTS;
            attempt++
          ) {
            // biome-ignore lint/performance/noAwaitInLoops: each attempt re-reads what the previous one lost to
            const ledger = await context.findUnique({
              where: { threadId },
              select: { v: true, isIncomplete: true, entries: true },
            });
            if (ledger == null) {
              return { ok: false };
            }
            const seen = new Set(ledger.entries.map((e) => e.pageId));
            const fresh = entries.filter((e) => {
              if (seen.has(e.pageId)) {
                return false;
              }
              seen.add(e.pageId);
              return true;
            });
            const room = Math.max(
              0,
              MAX_LEDGER_ENTRIES - ledger.entries.length,
            );
            const kept = fresh.slice(0, room);
            const isIncomplete =
              ledger.isIncomplete || fresh.length > kept.length;
            if (kept.length === 0 && isIncomplete === ledger.isIncomplete) {
              return { ok: true };
            }
            try {
              const { count } = await context.updateMany({
                where: { threadId, v: ledger.v },
                data: {
                  entries: {
                    push: kept.map((e) => ({
                      pageId: e.pageId,
                      path: e.path,
                      via: e.via,
                      firstReadAt: now,
                    })),
                  },
                  isIncomplete,
                },
              });
              if (count > 0) {
                return { ok: true };
              }
            } catch (err) {
              // P2034: the query engine gave up after write conflicts; read again
              if (!isKnownRequestError(err, 'P2034')) {
                throw err;
              }
            }
          }
          logger.warn(
            `Gave up appending to the read ledger of thread ${threadId} after ${LEDGER_APPEND_MAX_ATTEMPTS} attempts`,
          );
          return { ok: false };
        },

        async markLedgerIncompleteIfExists(threadId: string): Promise<void> {
          const context =
            Prisma.getExtensionContext<typeof prisma.aichatreadledgers>(this);
          await context.updateMany({
            where: { threadId },
            data: { isIncomplete: true },
          });
        },

        async loadLedger(
          threadId: string,
        ): Promise<ChatReadLedgerDocument | null> {
          const context =
            Prisma.getExtensionContext<typeof prisma.aichatreadledgers>(this);
          const row = await context.findUnique({ where: { threadId } });
          return row == null ? null : toLedgerDocument(row);
        },

        async deleteLedger(threadId: string): Promise<void> {
          const context =
            Prisma.getExtensionContext<typeof prisma.aichatreadledgers>(this);
          await context.deleteMany({ where: { threadId } });
        },
      },
    },
  });
});

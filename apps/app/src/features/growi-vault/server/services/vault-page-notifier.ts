import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import {
  VAULT_PLACEMENT_BATCH_SIZE,
  type VaultInstruction,
} from '@growi/core/dist/interfaces/vault';

import type { PagesWrittenInBulkEvent } from '~/server/events/page';
import loggerFactory from '~/utils/logger';

import { writeInstruction as defaultWriteInstruction } from './vault-instruction-writer';

const logger = loggerFactory(
  'growi:features:growi-vault:service:vault-page-notifier',
);

type PageLike = { readonly _id: { toString(): string } };

const idOf = (page: PageLike | null | undefined): string[] =>
  page?._id == null ? [] : [page._id.toString()];

const idsOf = (pages: unknown): string[] =>
  Array.isArray(pages)
    ? pages.flatMap((page: PageLike | null | undefined) => idOf(page))
    : [];

/** Splits (deduped) page ids into place-pages instructions of at most the batch size. */
const placePagesInstructions = (
  pageIds: readonly string[],
): VaultInstruction[] => {
  const unique = [...new Set(pageIds)];
  const instructions: VaultInstruction[] = [];
  for (let i = 0; i < unique.length; i += VAULT_PLACEMENT_BATCH_SIZE) {
    instructions.push({
      op: 'place-pages',
      payload: { pageIds: unique.slice(i, i + VAULT_PLACEMENT_BATCH_SIZE) },
    });
  }
  return instructions;
};

const toInstructions = (event: PagesWrittenInBulkEvent): VaultInstruction[] => {
  if ('subtreePath' in event) {
    return [
      {
        op: 'reconcile',
        payload: {
          runId: randomUUID(),
          scope: { kind: 'subtree', pagePath: event.subtreePath },
          maxPages: null,
        },
      },
    ];
  }
  return placePagesInstructions(event.pageIds);
};

/**
 * Event name -> instructions to write. Only page ids are extracted: a page's path
 * and grant are never carried, so placement is always decided from the database.
 * `syncDescendantsUpdate` is deliberately absent: it also fires after rename,
 * delete and grant changes, which their own events already cover.
 */
const INSTRUCTIONS_BY_EVENT: Readonly<
  Record<string, (...args: never[]) => VaultInstruction[]>
> = {
  create: (page: PageLike) => placePagesInstructions(idOf(page)),
  update: (page: PageLike) => placePagesInstructions(idOf(page)),
  delete: (page: PageLike) => placePagesInstructions(idOf(page)),
  deleteCompletely: (page: PageLike) => placePagesInstructions(idOf(page)),
  // The reverted page is null when the update found nothing; the trashed page
  // has the same id.
  revert: (trashed: PageLike, reverted: PageLike | null) =>
    placePagesInstructions(idOf(reverted ?? trashed)),
  rename: (payload?: { page?: PageLike }) =>
    placePagesInstructions(idOf(payload?.page)),
  updateMany: (pages: unknown) => placePagesInstructions(idsOf(pages)),
  syncDescendantsDelete: (pages: unknown) =>
    placePagesInstructions(idsOf(pages)),
  pagesWrittenInBulk: (event: PagesWrittenInBulkEvent) => toInstructions(event),
};

export type VaultPageNotifier = {
  start(): void;
  stop(): void;
};

export const createVaultPageNotifier = ({
  pageEvent,
  writeInstruction = defaultWriteInstruction,
}: {
  pageEvent: Pick<EventEmitter, 'on' | 'off'>;
  writeInstruction?: (instruction: VaultInstruction) => Promise<boolean>;
}): VaultPageNotifier => {
  const listeners = Object.entries(INSTRUCTIONS_BY_EVENT).map(
    ([eventName, toInstructionList]) => {
      const listener = (...args: unknown[]): void => {
        try {
          for (const instruction of (
            toInstructionList as (...a: unknown[]) => VaultInstruction[]
          )(...args)) {
            // Not awaited: the page operation must not wait for, or fail on, a Vault write.
            void writeInstruction(instruction).catch((err) => {
              logger.error(
                { err, eventName },
                'Failed to write a vault instruction',
              );
            });
          }
        } catch (err) {
          logger.error({ err, eventName }, 'Failed to handle a page event');
        }
      };
      return { eventName, listener };
    },
  );

  let started = false;

  return {
    start() {
      if (started) return;
      started = true;
      for (const { eventName, listener } of listeners) {
        pageEvent.on(eventName, listener);
      }
    },
    stop() {
      if (!started) return;
      started = false;
      for (const { eventName, listener } of listeners) {
        pageEvent.off(eventName, listener);
      }
    },
  };
};

/**
 * Integration tests for processInstruction against a real MongoDB.
 *
 * Only placePages is replaced, so each test can script how applying a
 * place-pages instruction goes; the instruction documents are read and
 * written through the real VaultInstructionModel.
 *
 * This worker's in-process server is stopped while each test runs, otherwise
 * its change stream would pick up and apply the seeded instructions.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import type { Logger } from '@growi/logger';
import mongoose from 'mongoose';
import {
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { type MockProxy, mockClear } from 'vitest-mock-extended';

import { VaultInstructionModel } from '../models/vault-instruction.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { CLIENT_PAIRING_EXPLANATION } from '../services/client-pairing-message.js';
import { placePages } from '../services/placement/index.js';
import { loadFormatState } from '../services/vault-format-gate.js';
import { processInstruction } from '../services/vault-instruction-processor.js';
import { withServerStopped } from './setup/with-server-stopped.js';

vi.mock('../services/placement/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/placement/index.js')>()),
  placePages: vi.fn(),
}));

// One logger per name: the in-process server shares this module graph, so
// assertions read only the processor's own logger.
const loggers = vi.hoisted(() => new Map<string, MockProxy<Logger>>());

vi.mock('@growi/logger', async (importOriginal) => {
  const { mock } = await import('vitest-mock-extended');
  return {
    ...(await importOriginal<typeof import('@growi/logger')>()),
    loggerFactory: (name: string): MockProxy<Logger> => {
      const existing = loggers.get(name);
      if (existing != null) {
        return existing;
      }
      const created = mock<Logger>();
      loggers.set(name, created);
      return created;
    },
  };
});

const applyMock = vi.mocked(placePages);

const PLACED = { placedPageCount: 1, touchedNamespaces: [] };

function processorLogger(): MockProxy<Logger> {
  const logger = loggers.get('growi:vault-manager:vault-instruction-processor');
  if (logger == null) {
    throw new Error('the processor logger was never created');
  }
  return logger;
}

class CustomApplyError extends Error {}

// Inserted through the native collection so the test controls every field,
// including an op the Mongoose schema no longer accepts.
async function insertInstruction(
  fields: Record<string, unknown> = {},
): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  await VaultInstructionModel.collection.insertOne({
    op: 'place-pages',
    payload: { pageIds: [new mongoose.Types.ObjectId().toHexString()] },
    issuedAt: new Date(),
    processedAt: null,
    abandonedAt: null,
    attempts: 0,
    lastError: null,
    ...fields,
    _id,
  });
  return _id.toHexString();
}

function findRaw(id: string): Promise<Record<string, unknown> | null> {
  return VaultInstructionModel.collection.findOne({
    _id: new mongoose.Types.ObjectId(id),
  });
}

function recordingSleep(): {
  readonly delays: number[];
  readonly sleep: (ms: number) => Promise<void>;
} {
  const delays: number[] = [];
  const sleep = (ms: number): Promise<void> => {
    delays.push(ms);
    return Promise.resolve();
  };
  return { delays, sleep };
}

/** Makes the next `count` instruction writes (markProcessed / markAbandoned) reject. */
function failingRecordWrites(
  count: number,
): MockInstance<typeof VaultInstructionModel.updateOne> {
  const spy = vi.spyOn(VaultInstructionModel, 'updateOne');
  for (let i = 1; i <= count; i += 1) {
    spy.mockRejectedValueOnce(new Error(`record failure ${i}`));
  }
  return spy;
}

/** Runs the scenario with the server stopped, on a vault whose content format is current. */
function inStoppedServer(scenario: () => Promise<void>): Promise<void> {
  return withServerStopped(async () => {
    await VaultSyncStateModel.updateOne(
      { _id: 'singleton' },
      {
        $set: {
          contentFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
          applyRetry: null,
        },
      },
      { upsert: true },
    );
    await loadFormatState();
    await scenario();
  });
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'processInstruction',
  () => {
    beforeEach(() => {
      applyMock.mockReset();
      for (const logger of loggers.values()) {
        mockClear(logger);
      }
    });

    it('abandons an instruction of an unknown op without applying or waiting', async () => {
      await inStoppedServer(async () => {
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction({
          op: 'grant-change-prefix',
          payload: { namespace: 'public', oldPrefix: '/a', newPrefix: '/a' },
        });

        const outcome = await processInstruction(id, {
          signal: new AbortController().signal,
          sleep,
        });

        expect(outcome).toBe('abandoned');
        expect(delays).toEqual([]);
        expect(applyMock).not.toHaveBeenCalled();
        const raw = await findRaw(id);
        expect(raw?.abandonedAt).toBeInstanceOf(Date);
        expect(raw?.attempts).toBe(0);
        expect(raw?.lastError).toEqual(
          expect.stringContaining('unknown op "grant-change-prefix"'),
        );
        expect(raw?.lastError).not.toEqual(
          expect.stringContaining(CLIENT_PAIRING_EXPLANATION),
        );
        expect(raw?.processedAt).toBeNull();
        expect(processorLogger().error.mock.calls).toEqual([
          [
            expect.objectContaining({
              instructionId: id,
              op: 'grant-change-prefix',
              attempts: 0,
            }),
            expect.any(String),
          ],
        ]);
      });
    });

    it.each([
      {
        op: 'upsert',
        payload: {
          namespace: 'public',
          pageId: 'p',
          pagePath: '/a',
          revisionId: 'r',
        },
      },
      {
        op: 'bulk-upsert',
        payload: { namespace: 'public', entries: [] },
      },
      {
        op: 'remove',
        payload: { namespace: 'public', pageId: 'p', pagePath: '/a' },
      },
      {
        op: 'rename-prefix',
        payload: { namespace: 'public', oldPrefix: '/a', newPrefix: '/b' },
      },
      { op: 'reset-all', payload: {} },
    ])('abandons an instruction of the removed op $op with the version pairing explained, without applying it', async ({
      op,
      payload,
    }) => {
      await inStoppedServer(async () => {
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction({ op, payload });

        const outcome = await processInstruction(id, {
          signal: new AbortController().signal,
          sleep,
        });

        expect(outcome).toBe('abandoned');
        expect(delays).toEqual([]);
        expect(applyMock).not.toHaveBeenCalled();
        const raw = await findRaw(id);
        expect(raw?.abandonedAt).toBeInstanceOf(Date);
        expect(raw?.processedAt).toBeNull();
        expect(raw?.attempts).toBe(0);
        expect(raw?.lastError).toEqual(
          expect.stringContaining(CLIENT_PAIRING_EXPLANATION),
        );
        expect(raw?.lastError).toEqual(expect.stringContaining(`"${op}"`));
      });
    });

    it.each([
      {
        state: 'already processed',
        seed: () => insertInstruction({ processedAt: new Date() }),
      },
      {
        state: 'already abandoned',
        // Recent, so the 30-day TTL monitor cannot delete it mid-test.
        seed: () =>
          insertInstruction({
            abandonedAt: new Date(Date.now() - 60_000),
            attempts: 7,
            lastError: 'earlier failure',
          }),
      },
      {
        state: 'missing',
        seed: () =>
          Promise.resolve(new mongoose.Types.ObjectId().toHexString()),
      },
    ])('skips an instruction that is $state without applying it', async ({
      seed,
    }) => {
      await inStoppedServer(async () => {
        const id = await seed();
        const before = await findRaw(id);

        const outcome = await processInstruction(id, {
          signal: new AbortController().signal,
        });

        expect(outcome).toBe('skipped');
        expect(applyMock).not.toHaveBeenCalled();
        expect(await findRaw(id)).toEqual(before);
      });
    });

    it('requeues after the first delay whatever kind of error applying raises', async () => {
      await inStoppedServer(async () => {
        const errors: readonly unknown[] = [
          new Error('plain'),
          new TypeError('type'),
          new CustomApplyError('custom'),
          'not an error object',
        ];
        const results: unknown[] = [];

        for (const error of errors) {
          applyMock.mockReset();
          applyMock.mockRejectedValue(error);
          const { delays, sleep } = recordingSleep();
          // biome-ignore lint/performance/noAwaitInLoops: instructions are processed one at a time
          const id = await insertInstruction();

          const outcome = await processInstruction(id, {
            signal: new AbortController().signal,
            sleep,
          });
          const raw = await findRaw(id);
          results.push({ outcome, delays, attempts: raw?.attempts });
        }

        expect(results).toEqual(
          errors.map(() => ({
            outcome: { kind: 'requeue', delayMs: 1_000 },
            delays: [],
            attempts: 0,
          })),
        );
      });
    });

    it('shows the error name as the last error of the retry state when the error message is empty', async () => {
      await inStoppedServer(async () => {
        applyMock.mockRejectedValue(new RangeError(''));
        const { sleep } = recordingSleep();
        const id = await insertInstruction();

        await processInstruction(id, {
          signal: new AbortController().signal,
          sleep,
        });

        const state = await VaultSyncStateModel.getSingleton();
        expect(state?.applyRetry?.lastError).toBe('RangeError');
      });
    });

    it('still reports processed when updating lastProcessedAt fails', async () => {
      await inStoppedServer(async () => {
        applyMock.mockResolvedValue(PLACED);
        const touch = vi
          .spyOn(VaultSyncStateModel, 'touchLastProcessedAt')
          .mockRejectedValue(new Error('sync state unavailable'));
        const id = await insertInstruction();

        try {
          const outcome = await processInstruction(id, {
            signal: new AbortController().signal,
          });

          expect(touch).toHaveBeenCalled();
          expect(outcome).toBe('processed');
          expect((await findRaw(id))?.processedAt).toBeInstanceOf(Date);
        } finally {
          touch.mockRestore();
        }
      });
    });

    it('retries only the processed record, not the apply, when markProcessed fails once', async () => {
      await inStoppedServer(async () => {
        applyMock.mockResolvedValue(PLACED);
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction();
        const writes = failingRecordWrites(1);

        try {
          const outcome = await processInstruction(id, {
            signal: new AbortController().signal,
            sleep,
          });

          expect(outcome).toBe('processed');
          expect(applyMock).toHaveBeenCalledTimes(1);
          expect(delays).toEqual([1_000]);
          const raw = await findRaw(id);
          expect(raw?.processedAt).toBeInstanceOf(Date);
          expect(raw?.abandonedAt).toBeNull();
          expect(raw?.attempts).toBe(0);
          expect(processorLogger().error.mock.calls).toEqual([
            [
              expect.objectContaining({ instructionId: id, attempt: 1 }),
              expect.any(String),
            ],
          ]);
        } finally {
          writes.mockRestore();
        }
      });
    });

    it('keeps retrying the processed record past the listed delays, reporting attempts 1 and 21 as errors', async () => {
      await inStoppedServer(async () => {
        applyMock.mockResolvedValue(PLACED);
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction();
        const writes = failingRecordWrites(21);

        try {
          const outcome = await processInstruction(id, {
            signal: new AbortController().signal,
            sleep,
          });

          expect(outcome).toBe('processed');
          expect(applyMock).toHaveBeenCalledTimes(1);
          expect(delays).toEqual([
            1_000,
            2_000,
            4_000,
            8_000,
            15_000,
            ...Array.from({ length: 16 }, () => 30_000),
          ]);
          expect((await findRaw(id))?.processedAt).toBeInstanceOf(Date);
          expect(processorLogger().error.mock.calls).toEqual([
            [
              expect.objectContaining({ instructionId: id, attempt: 1 }),
              expect.any(String),
            ],
            [
              expect.objectContaining({ instructionId: id, attempt: 21 }),
              expect.any(String),
            ],
          ]);
        } finally {
          writes.mockRestore();
        }
      });
    });

    it('retries the abandoned record and logs the abandon once, after the record is written', async () => {
      await inStoppedServer(async () => {
        const { sleep } = recordingSleep();
        const id = await insertInstruction({
          op: 'grant-change-prefix',
          payload: { namespace: 'public', oldPrefix: '/a', newPrefix: '/a' },
        });
        const writes = failingRecordWrites(1);

        try {
          const outcome = await processInstruction(id, {
            signal: new AbortController().signal,
            sleep,
          });

          expect(outcome).toBe('abandoned');
          const raw = await findRaw(id);
          expect(raw?.abandonedAt).toBeInstanceOf(Date);
          expect(raw?.attempts).toBe(0);
          expect(raw?.lastError).toEqual(
            expect.stringContaining('grant-change-prefix'),
          );
          expect(raw?.processedAt).toBeNull();
          const { error } = processorLogger();
          expect(error.mock.calls).toEqual([
            [
              expect.objectContaining({ instructionId: id, attempt: 1 }),
              expect.any(String),
            ],
            [
              expect.objectContaining({
                instructionId: id,
                op: 'grant-change-prefix',
                attempts: 0,
              }),
              expect.any(String),
            ],
          ]);
          const successfulWriteOrder = writes.mock.invocationCallOrder.at(-1);
          const abandonLogOrder = error.mock.invocationCallOrder.at(-1);
          expect(successfulWriteOrder).toBeDefined();
          expect(abandonLogOrder).toBeGreaterThan(successfulWriteOrder ?? 0);
        } finally {
          writes.mockRestore();
        }
      });
    });

    it('returns aborted while the processed record keeps failing when stopped during its retry wait', async () => {
      await inStoppedServer(async () => {
        applyMock.mockResolvedValue(PLACED);
        const controller = new AbortController();
        const abortWhileWaiting = (): Promise<void> => {
          controller.abort();
          return Promise.resolve();
        };
        const id = await insertInstruction();
        const writes = failingRecordWrites(50);

        try {
          const outcome = await processInstruction(id, {
            signal: controller.signal,
            sleep: abortWhileWaiting,
          });

          expect(outcome).toBe('aborted');
          const raw = await findRaw(id);
          expect(raw?.processedAt).toBeNull();
          expect(raw?.abandonedAt).toBeNull();
        } finally {
          writes.mockRestore();
        }
      });
    });

    it('records a successful apply as processed even when stopped while that apply was running', async () => {
      await inStoppedServer(async () => {
        const controller = new AbortController();
        applyMock.mockImplementation(() => {
          controller.abort();
          return Promise.resolve(PLACED);
        });
        const id = await insertInstruction();

        const outcome = await processInstruction(id, {
          signal: controller.signal,
        });

        expect(outcome).toBe('processed');
        expect(applyMock).toHaveBeenCalledTimes(1);
        const raw = await findRaw(id);
        expect(raw?.processedAt).toBeInstanceOf(Date);
        expect(raw?.abandonedAt).toBeNull();
      });
    });

    it('returns aborted after one failed processed record when stopped while the successful apply was running', async () => {
      await inStoppedServer(async () => {
        const controller = new AbortController();
        applyMock.mockImplementation(() => {
          controller.abort();
          return Promise.resolve(PLACED);
        });
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction();
        const writes = failingRecordWrites(50);

        try {
          const outcome = await processInstruction(id, {
            signal: controller.signal,
            sleep,
          });

          expect(outcome).toBe('aborted');
          expect(writes).toHaveBeenCalledTimes(1);
          expect(delays).toEqual([]);
          const raw = await findRaw(id);
          expect(raw?.processedAt).toBeNull();
          expect(raw?.abandonedAt).toBeNull();
          expect(processorLogger().error.mock.calls).toEqual([
            [
              expect.objectContaining({ instructionId: id, attempt: 1 }),
              expect.any(String),
            ],
          ]);
        } finally {
          writes.mockRestore();
        }
      });
    });

    it('retries reloading the instruction when the read itself fails, then processes it', async () => {
      await inStoppedServer(async () => {
        applyMock.mockResolvedValue(PLACED);
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction();
        const reads = vi
          .spyOn(VaultInstructionModel, 'findById')
          .mockRejectedValueOnce(new Error('read failure 1'))
          .mockRejectedValueOnce(new Error('read failure 2'));

        try {
          const outcome = await processInstruction(id, {
            signal: new AbortController().signal,
            sleep,
          });

          expect(outcome).toBe('processed');
          expect(delays).toEqual([1_000, 2_000]);
          expect((await findRaw(id))?.processedAt).toBeInstanceOf(Date);
        } finally {
          reads.mockRestore();
        }
      });
    });

    it('returns aborted from the reload without abandoning an unknown-op instruction when the signal is already aborted', async () => {
      await inStoppedServer(async () => {
        const id = await insertInstruction({
          op: 'grant-change-prefix',
          payload: { namespace: 'public', oldPrefix: '/a', newPrefix: '/a' },
        });
        const before = await findRaw(id);
        const controller = new AbortController();
        controller.abort();

        const outcome = await processInstruction(id, {
          signal: controller.signal,
        });

        expect(outcome).toBe('aborted');
        expect(await findRaw(id)).toEqual(before);
        expect(processorLogger().error).not.toHaveBeenCalled();
      });
    });

    it('returns aborted without writing the abandoned record when stopped before abandoning an unknown-op instruction', async () => {
      await inStoppedServer(async () => {
        const id = await insertInstruction({
          op: 'grant-change-prefix',
          payload: { namespace: 'public', oldPrefix: '/a', newPrefix: '/a' },
        });
        const before = await findRaw(id);
        const controller = new AbortController();
        const originalFindById = VaultInstructionModel.findById;
        const reads = vi
          .spyOn(VaultInstructionModel, 'findById')
          .mockImplementationOnce((...args) => {
            controller.abort();
            return originalFindById.apply(VaultInstructionModel, args);
          });

        try {
          const outcome = await processInstruction(id, {
            signal: controller.signal,
          });

          expect(outcome).toBe('aborted');
          expect(await findRaw(id)).toEqual(before);
          expect(processorLogger().error).not.toHaveBeenCalled();
        } finally {
          reads.mockRestore();
        }
      });
    });
  },
);

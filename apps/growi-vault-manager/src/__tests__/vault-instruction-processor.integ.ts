/**
 * Integration tests for processInstruction against a real MongoDB.
 *
 * Only VaultNamespaceBuilder.applyInstruction is replaced, so each test can
 * script how applying an instruction fails; the instruction documents are
 * read and written through the real VaultInstructionModel.
 *
 * This worker's in-process server is stopped while each test runs, otherwise
 * its change stream would pick up and apply the seeded instructions.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { randomUUID } from 'node:crypto';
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
import { processInstruction } from '../services/vault-instruction-processor.js';
import {
  applyInstruction,
  NamespaceStateNotRecordedError,
} from '../services/vault-namespace-builder.js';
import { restartIntegServer } from './setup/integ-server.js';

vi.mock('../services/vault-namespace-builder.js', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../services/vault-namespace-builder.js')
  >()),
  applyInstruction: vi.fn(),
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

const applyMock = vi.mocked(applyInstruction);

function processorLogger(): MockProxy<Logger> {
  const logger = loggers.get('growi:vault-manager:vault-instruction-processor');
  if (logger == null) {
    throw new Error('the processor logger was never created');
  }
  return logger;
}

const BOUNDED_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

class CustomApplyError extends Error {}

// Inserted through the native collection so the test controls every field,
// including an op the Mongoose schema no longer accepts.
async function insertInstruction(
  fields: Record<string, unknown> = {},
): Promise<string> {
  const _id = new mongoose.Types.ObjectId();
  await VaultInstructionModel.collection.insertOne({
    op: 'upsert',
    payload: {
      namespace: 'public',
      pageId: randomUUID(),
      pagePath: '/page',
      revisionId: randomUUID(),
    },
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

function failingTimes(count: number): void {
  let calls = 0;
  applyMock.mockImplementation(() => {
    calls += 1;
    return calls <= count
      ? Promise.reject(new Error(`failure ${calls}`))
      : Promise.resolve();
  });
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

async function withServerStopped(scenario: () => Promise<void>): Promise<void> {
  let failure: unknown;
  await restartIntegServer(async () => {
    await mongoose.connect(process.env.MONGO_URI as string);
    try {
      await VaultInstructionModel.deleteMany({});
      await scenario();
    } catch (error) {
      failure = error;
    } finally {
      await VaultInstructionModel.deleteMany({});
      await mongoose.disconnect();
    }
  });
  if (failure != null) {
    throw failure;
  }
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

    it('marks the instruction processed without writing attempts when a retry succeeds', async () => {
      await withServerStopped(async () => {
        failingTimes(2);
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction();
        const startedAt = new Date();

        const outcome = await processInstruction(id, {
          signal: new AbortController().signal,
          sleep,
        });

        expect(outcome).toBe('processed');
        expect(delays).toEqual([1_000, 2_000]);
        expect(applyMock).toHaveBeenLastCalledWith(
          expect.objectContaining({ _id: id, op: 'upsert' }),
        );
        const raw = await findRaw(id);
        expect(raw?.processedAt).toBeInstanceOf(Date);
        expect(raw?.abandonedAt).toBeNull();
        expect(raw?.attempts).toBe(0);
        expect(raw?.lastError).toBeNull();
        const syncState = await VaultSyncStateModel.getSingleton();
        expect(syncState?.lastProcessedAt?.getTime()).toBeGreaterThanOrEqual(
          startedAt.getTime(),
        );
      });
    });

    it('abandons a bounded-policy instruction with the attempt count and last error once the schedule is used up', async () => {
      await withServerStopped(async () => {
        failingTimes(Number.POSITIVE_INFINITY);
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction();

        const outcome = await processInstruction(id, {
          signal: new AbortController().signal,
          sleep,
        });

        expect(outcome).toBe('abandoned');
        expect(delays).toEqual(BOUNDED_DELAYS_MS);
        const raw = await findRaw(id);
        expect(raw?.abandonedAt).toBeInstanceOf(Date);
        expect(raw?.attempts).toBe(7);
        expect(raw?.lastError).toBe('failure 7');
        expect(raw?.processedAt).toBeNull();
        expect(processorLogger().error.mock.calls).toEqual([
          [
            expect.objectContaining({
              instructionId: id,
              op: 'upsert',
              attempts: 7,
              lastError: 'failure 7',
            }),
            expect.any(String),
          ],
        ]);
      });
    });

    it('abandons an instruction whose op has no failure policy without applying or waiting', async () => {
      await withServerStopped(async () => {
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
          expect.stringContaining('grant-change-prefix'),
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
      await withServerStopped(async () => {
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

    it('keeps retrying reset-all past the bounded schedule until it succeeds, reporting attempts 1 and 21 as errors', async () => {
      await withServerStopped(async () => {
        failingTimes(21);
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction({ op: 'reset-all', payload: {} });

        const outcome = await processInstruction(id, {
          signal: new AbortController().signal,
          sleep,
        });

        expect(outcome).toBe('processed');
        expect(delays).toEqual([
          ...BOUNDED_DELAYS_MS,
          ...Array.from({ length: 15 }, () => 30_000),
        ]);
        const raw = await findRaw(id);
        expect(raw?.processedAt).toBeInstanceOf(Date);
        expect(raw?.abandonedAt).toBeNull();
        expect(raw?.attempts).toBe(0);
        const logger = processorLogger();
        expect(logger.error.mock.calls).toEqual([
          [
            expect.objectContaining({ instructionId: id, attempt: 1 }),
            expect.any(String),
          ],
          [
            expect.objectContaining({ instructionId: id, attempt: 21 }),
            expect.any(String),
          ],
        ]);
        expect(logger.debug).toHaveBeenCalledTimes(21);
      });
    });

    it('returns aborted and leaves the instruction untouched when stopped during a retry wait', async () => {
      await withServerStopped(async () => {
        failingTimes(Number.POSITIVE_INFINITY);
        const controller = new AbortController();
        const abortWhileWaiting = (): Promise<void> => {
          controller.abort();
          return Promise.resolve();
        };
        const id = await insertInstruction();

        const outcome = await processInstruction(id, {
          signal: controller.signal,
          sleep: abortWhileWaiting,
        });

        expect(outcome).toBe('aborted');
        const raw = await findRaw(id);
        expect(raw?.processedAt).toBeNull();
        expect(raw?.abandonedAt).toBeNull();
        expect(raw?.attempts).toBe(0);
        expect(raw?.lastError).toBeNull();
      });
    });

    it('gives the same outcome whatever kind of error applying raises', async () => {
      await withServerStopped(async () => {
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
            outcome: 'abandoned',
            delays: BOUNDED_DELAYS_MS,
            attempts: 7,
          })),
        );
      });
    });

    it('records the error name as lastError when the error message is empty', async () => {
      await withServerStopped(async () => {
        applyMock.mockRejectedValue(new RangeError(''));
        const { sleep } = recordingSleep();
        const id = await insertInstruction();

        await processInstruction(id, {
          signal: new AbortController().signal,
          sleep,
        });

        expect((await findRaw(id))?.lastError).toBe('RangeError');
      });
    });

    it('still reports processed when updating lastProcessedAt fails', async () => {
      await withServerStopped(async () => {
        applyMock.mockResolvedValue(undefined);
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
      await withServerStopped(async () => {
        applyMock.mockResolvedValue(undefined);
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

    it('keeps retrying the processed record past the bounded schedule, reporting attempts 1 and 21 as errors', async () => {
      await withServerStopped(async () => {
        applyMock.mockResolvedValue(undefined);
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
            ...BOUNDED_DELAYS_MS,
            ...Array.from({ length: 15 }, () => 30_000),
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
      await withServerStopped(async () => {
        failingTimes(Number.POSITIVE_INFINITY);
        const { sleep } = recordingSleep();
        const id = await insertInstruction();
        const writes = failingRecordWrites(1);

        try {
          const outcome = await processInstruction(id, {
            signal: new AbortController().signal,
            sleep,
          });

          expect(outcome).toBe('abandoned');
          const raw = await findRaw(id);
          expect(raw?.abandonedAt).toBeInstanceOf(Date);
          expect(raw?.attempts).toBe(7);
          expect(raw?.lastError).toBe('failure 7');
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
                op: 'upsert',
                attempts: 7,
                lastError: 'failure 7',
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
      await withServerStopped(async () => {
        applyMock.mockResolvedValue(undefined);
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
      await withServerStopped(async () => {
        const controller = new AbortController();
        applyMock.mockImplementation(() => {
          controller.abort();
          return Promise.resolve();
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
      await withServerStopped(async () => {
        const controller = new AbortController();
        applyMock.mockImplementation(() => {
          controller.abort();
          return Promise.resolve();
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
      await withServerStopped(async () => {
        applyMock.mockResolvedValue(undefined);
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

    it('returns aborted from the reload without abandoning a no-policy instruction when the signal is already aborted', async () => {
      await withServerStopped(async () => {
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

    it('returns aborted without writing the abandoned record when stopped before abandoning a no-policy instruction', async () => {
      await withServerStopped(async () => {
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

    it('runs the pending state recording instead of re-applying after the ref moved, and abandons when it keeps failing', async () => {
      await withServerStopped(async () => {
        // A namespace with no ref makes every completeRecording() reject.
        const namespace = `ns-without-ref-${randomUUID()}`;
        applyMock.mockRejectedValueOnce(
          new NamespaceStateNotRecordedError(
            namespace,
            new Error('state store unavailable'),
          ),
        );
        const { delays, sleep } = recordingSleep();
        const id = await insertInstruction();

        const outcome = await processInstruction(id, {
          signal: new AbortController().signal,
          sleep,
        });

        expect(outcome).toBe('abandoned');
        expect(applyMock).toHaveBeenCalledTimes(1);
        expect(delays).toEqual(BOUNDED_DELAYS_MS);
        const raw = await findRaw(id);
        expect(raw?.abandonedAt).toBeInstanceOf(Date);
        expect(raw?.attempts).toBe(7);
        expect(raw?.lastError).toEqual(
          expect.stringContaining(`namespace ${namespace} has no ref`),
        );
        expect(raw?.processedAt).toBeNull();
      });
    });
  },
);

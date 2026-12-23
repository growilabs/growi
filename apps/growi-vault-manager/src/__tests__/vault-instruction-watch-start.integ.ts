/**
 * Integration tests for where VaultInstructionModel.watchInserts starts
 * delivering inserts, against a real MongoDB.
 *
 * A stream opened from an operation time must deliver instructions inserted
 * after that time even when they were written before the stream was opened
 * (research.md, "指示を受け取る接続のエラー").
 *
 * "Not delivered" is decided by a sentinel inserted after the stream has
 * started: events on one collection arrive in oplog order, so anything the
 * stream was going to deliver from before the sentinel arrives before it.
 *
 * This worker's in-process server is stopped while each test runs, otherwise
 * its change stream would pick up and apply the seeded instructions.
 *
 * This test suite is enabled only when RUN_VAULT_INTEG=true is set.
 */

import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';

import {
  type OperationTime,
  type VaultChangeStream,
  VaultInstructionModel,
  type WatchInsertsStart,
} from '../models/vault-instruction.js';
import { withServerStopped } from './setup/with-server-stopped.js';

type InsertEvent = {
  readonly documentKey: { readonly _id: mongoose.Types.ObjectId };
  readonly clusterTime: OperationTime;
};

async function insertInstruction(
  id: mongoose.Types.ObjectId = new mongoose.Types.ObjectId(),
): Promise<string> {
  const doc = await VaultInstructionModel.create({
    _id: id,
    op: 'upsert',
    payload: { namespace: 'public', pageId: randomUUID() },
    issuedAt: new Date(),
  });
  return String(doc._id);
}

// A write outside vault_instructions, so the clock moves on between the
// insert under test and opening the stream.
async function writeElsewhere(): Promise<void> {
  await mongoose.connection
    .collection('watch_start_probe')
    .insertOne({ at: new Date() });
}

/**
 * Opens a stream, waits until it is running, inserts a sentinel instruction
 * and resolves with every delivered event up to and including the sentinel.
 */
async function eventsUntilSentinel(
  start?: WatchInsertsStart,
): Promise<{ readonly sentinelId: string; readonly events: InsertEvent[] }> {
  const stream: VaultChangeStream = VaultInstructionModel.watchInserts(start);
  try {
    const events: InsertEvent[] = [];
    // Known before inserting: its event may arrive before the insert returns.
    const sentinel = new mongoose.Types.ObjectId();
    const sentinelId = String(sentinel);
    const sentinelSeen = new Promise<void>((resolve, reject) => {
      stream.on('change', (event: InsertEvent) => {
        events.push(event);
        if (String(event.documentKey._id) === sentinelId) {
          resolve();
        }
      });
      stream.once('error', reject);
    });
    // Emitted once the server has answered the aggregate that opens the stream.
    await new Promise((resolve) => stream.once('resumeTokenChanged', resolve));
    await insertInstruction(sentinel);
    await sentinelSeen;
    return { sentinelId, events };
  } finally {
    await stream.close();
  }
}

function idsOf(events: readonly InsertEvent[]): string[] {
  return events.map((event) => String(event.documentKey._id));
}

function nextIncrement(time: OperationTime): OperationTime {
  return new mongoose.mongo.Timestamp({
    t: time.getHighBits(),
    i: time.getLowBits() + 1,
  });
}

function isAtOrBefore(a: OperationTime, b: OperationTime): boolean {
  const [aSeconds, bSeconds] = [a.getHighBits() >>> 0, b.getHighBits() >>> 0];
  if (aSeconds !== bSeconds) {
    return aSeconds < bSeconds;
  }
  return a.getLowBits() >>> 0 <= b.getLowBits() >>> 0;
}

async function pingOperationTime(): Promise<OperationTime> {
  const reply = await mongoose.connection.db?.command({ ping: 1 });
  const operationTime = reply?.operationTime;
  if (!(operationTime instanceof mongoose.mongo.Timestamp)) {
    throw new Error('ping did not report an operation time');
  }
  return operationTime;
}

async function expectInsertBeforeWatchDelivered(): Promise<void> {
  const startAtOperationTime =
    await VaultInstructionModel.currentOperationTime();
  const targetId = await insertInstruction();
  await writeElsewhere();

  const { sentinelId, events } = await eventsUntilSentinel({
    startAtOperationTime,
  });

  const ids = idsOf(events);
  expect(ids.filter((id) => id === targetId)).toHaveLength(1);
  expect(ids.indexOf(targetId)).toBeLessThan(ids.indexOf(sentinelId));
}

(process.env.RUN_VAULT_INTEG === 'true' ? describe : describe.skip)(
  'VaultInstructionModel.watchInserts start position',
  () => {
    it('delivers an instruction inserted after the operation time but before the stream was opened', async () => {
      await withServerStopped(async () => {
        for (let iteration = 0; iteration < 20; iteration++) {
          // biome-ignore lint/performance/noAwaitInLoops: each run must be alone so another run's writes cannot fill its gap
          await expectInsertBeforeWatchDelivered();
        }
      });
    });

    it('reports an operation time no later than that of a ping issued right after it', async () => {
      await withServerStopped(async () => {
        for (let iteration = 0; iteration < 20; iteration++) {
          // biome-ignore lint/performance/noAwaitInLoops: each pair must be read back to back
          const reported = await VaultInstructionModel.currentOperationTime();
          const pinged = await pingOperationTime();

          expect(isAtOrBefore(reported, pinged)).toBe(true);
        }
      });
    });

    it('does not deliver an instruction inserted before a stream opened without a start position', async () => {
      await withServerStopped(async () => {
        await insertInstruction();
        await writeElsewhere();

        const { sentinelId, events } = await eventsUntilSentinel();

        expect(idsOf(events)).toEqual([sentinelId]);
      });
    });

    it('delivers instructions inserted after the operation time once each, in insertion order', async () => {
      await withServerStopped(async () => {
        const startAtOperationTime =
          await VaultInstructionModel.currentOperationTime();
        const firstId = await insertInstruction();
        const secondId = await insertInstruction();
        await writeElsewhere();

        const { sentinelId, events } = await eventsUntilSentinel({
          startAtOperationTime,
        });

        const ours = new Set([firstId, secondId, sentinelId]);
        expect(idsOf(events).filter((id) => ours.has(id))).toEqual([
          firstId,
          secondId,
          sentinelId,
        ]);
      });
    });

    it('includes an insert whose cluster time equals the start time and excludes it one increment later', async () => {
      await withServerStopped(async () => {
        const before = await VaultInstructionModel.currentOperationTime();
        const targetId = await insertInstruction();
        const { events } = await eventsUntilSentinel({
          startAtOperationTime: before,
        });
        const target = events.find(
          (event) => String(event.documentKey._id) === targetId,
        );
        if (target == null) {
          throw new Error('the target insert was not delivered at all');
        }
        const insertedAt = target.clusterTime;

        const atInsert = await eventsUntilSentinel({
          startAtOperationTime: insertedAt,
        });
        const afterInsert = await eventsUntilSentinel({
          startAtOperationTime: nextIncrement(insertedAt),
        });

        expect(idsOf(atInsert.events)[0]).toBe(targetId);
        expect(idsOf(afterInsert.events)).not.toContain(targetId);
      });
    });

    it('reports an unusable resume token as an error event and closes the stream', async () => {
      await withServerStopped(async () => {
        const stream = VaultInstructionModel.watchInserts({
          resumeToken: { _data: 'deadbeef' },
        });
        try {
          const error = await new Promise<unknown>((resolve) => {
            stream.once('error', resolve);
            stream.on('change', () => {});
          });

          expect(error).toBeInstanceOf(mongoose.mongo.MongoServerError);
          expect(stream.closed).toBe(true);
        } finally {
          await stream.close();
        }
      });
    });
  },
);

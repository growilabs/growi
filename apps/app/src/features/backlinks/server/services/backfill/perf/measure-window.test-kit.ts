import type { Db, MongoClient } from 'mongodb';

import {
  type DbDelta,
  diffDb,
  snapshotDb,
  startCommandRateSampler,
} from './db-metrics.test-kit';
import {
  type LiveReadKind,
  type LiveReadResult,
  startLiveReadProbe,
} from './live-read-probe.test-kit';
import {
  type RuntimeWindow,
  startRuntimeProbe,
} from './runtime-probes.test-kit';

const RATE_WINDOW_MS = 10_000;

export interface WindowMeasurement<T> {
  readonly result: T;
  readonly liveReads: LiveReadResult;
  readonly runtime: RuntimeWindow;
  /** Server-wide counted commands per second, one value per 10 s window. */
  readonly windowRates: readonly number[];
  readonly delta: DbDelta;
}

/** Runs `work` with the live-read probe and the runtime probe running and the database counted. */
export const measureWindow = async <T>(
  { db, client }: { readonly db: Db; readonly client: MongoClient },
  probe: {
    readonly readsPerSecond: number;
    readonly seed: number;
    readonly kinds: readonly LiveReadKind[];
  },
  work: () => Promise<T>,
): Promise<WindowMeasurement<T>> => {
  const before = await snapshotDb(db, client);
  const rates = startCommandRateSampler(db, RATE_WINDOW_MS);
  const runtime = startRuntimeProbe();
  const reads = startLiveReadProbe({
    ratePerSecond: probe.readsPerSecond,
    seed: probe.seed,
    kinds: probe.kinds,
  });
  let result: T;
  try {
    result = await work();
  } catch (err) {
    // The read loop and the samplers' timers would keep the worker alive past the failure.
    await Promise.allSettled([reads.stop(), rates.stop()]);
    runtime.stop();
    throw err;
  }
  const liveReads = await reads.stop();
  const runtimeWindow = runtime.stop();
  const windowRates = await rates.stop();
  const delta = await diffDb(db, client, before, await snapshotDb(db, client));
  return { result, liveReads, runtime: runtimeWindow, windowRates, delta };
};

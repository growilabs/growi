import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import { mulberry32 } from './perf-bodies.test-kit';
import { type Distribution, summarize } from './stats.test-kit';

export interface LiveReadKind {
  readonly name: string;
  readonly read: (rand: () => number) => Promise<unknown>;
}

export interface LiveReadResult {
  readonly ratePerSecond: number;
  readonly issued: number;
  readonly failed: number;
  readonly latencyMs: Readonly<Record<string, Distribution>>;
}

/**
 * Open-loop requests at a fixed mean rate with seeded jitter. Latency runs from each request's
 * intended start, not from when the blocked loop got round to sending it, so a request that
 * "arrives" during a parse is charged the wait (no coordinated omission).
 */
export const startLiveReadProbe = (params: {
  readonly ratePerSecond: number;
  readonly seed: number;
  readonly kinds: readonly LiveReadKind[];
}): { stop: () => Promise<LiveReadResult> } => {
  const { ratePerSecond, kinds } = params;
  const rand = mulberry32(params.seed);
  const samples = new Map<string, number[]>(kinds.map((k) => [k.name, []]));
  const inFlight = new Set<Promise<void>>();
  let stopped = false;
  let issued = 0;
  let failed = 0;

  const fire = (kind: LiveReadKind, intendedAt: number) => {
    issued += 1;
    const request = kind
      .read(rand)
      .then(
        () => {
          samples.get(kind.name)?.push(performance.now() - intendedAt);
        },
        () => {
          failed += 1;
        },
      )
      .finally(() => inFlight.delete(request));
    inFlight.add(request);
  };

  const loop = async () => {
    if (ratePerSecond <= 0) return;
    const meanIntervalMs = 1000 / ratePerSecond;
    let next = performance.now();
    while (!stopped) {
      next += meanIntervalMs * (0.5 + rand());
      const wait = next - performance.now();
      // biome-ignore lint/performance/noAwaitInLoops: the schedule is sequential by design
      if (wait > 0) await sleep(wait);
      fire(kinds[Math.floor(rand() * kinds.length)], next);
    }
  };
  const running = loop();

  return {
    stop: async () => {
      stopped = true;
      await running;
      await Promise.all([...inFlight]);
      return {
        ratePerSecond,
        issued,
        failed,
        latencyMs: Object.fromEntries(
          [...samples].map(([name, values]) => [name, summarize(values)]),
        ),
      };
    },
  };
};

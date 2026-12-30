import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { loadBackfillLinkResolver } from '../link-resolver';

type Gc = () => void;

/** `global.gc` under --expose-gc; otherwise the flag set at runtime and gc read from a fresh context. */
export const obtainGc = (): Gc => {
  const exposed = (globalThis as { gc?: Gc }).gc;
  if (exposed != null) return exposed;
  setFlagsFromString('--expose-gc');
  return runInNewContext('gc') as Gc;
};

export interface MemoryFigures {
  readonly heapUsed: number;
  readonly rss: number;
  readonly external: number;
  readonly arrayBuffers: number;
}

const readMemory = (): MemoryFigures => {
  const { heapUsed, rss, external, arrayBuffers } = process.memoryUsage();
  return { heapUsed, rss, external, arrayBuffers };
};

const minus = (a: MemoryFigures, b: MemoryFigures): MemoryFigures => ({
  heapUsed: a.heapUsed - b.heapUsed,
  rss: a.rss - b.rss,
  external: a.external - b.external,
  arrayBuffers: a.arrayBuffers - b.arrayBuffers,
});

const peakOf = (a: MemoryFigures, b: MemoryFigures): MemoryFigures => ({
  heapUsed: Math.max(a.heapUsed, b.heapUsed),
  rss: Math.max(a.rss, b.rss),
  external: Math.max(a.external, b.external),
  arrayBuffers: Math.max(a.arrayBuffers, b.arrayBuffers),
});

export interface EventLoopDelay {
  readonly resolutionMs: number;
  readonly count: number;
  readonly meanMs: number;
  readonly p50Ms: number;
  readonly p99Ms: number;
  readonly maxMs: number;
}

const NS_PER_MS = 1e6;

/**
 * Two histograms: Node's default 10 ms resolution (what is usually quoted, and conservative,
 * since every idle sample reads ~10 ms) and 1 ms (closer to each stall's real length). Each
 * sample is the interval between timer callbacks, so it includes the resolution.
 */
const EVENT_LOOP_RESOLUTIONS_MS = [10, 1];

export interface RuntimeWindow {
  readonly eventLoopDelay: readonly EventLoopDelay[];
  readonly memoryAtStart: MemoryFigures;
  readonly memoryPeak: MemoryFigures;
}

/** Event-loop delay and peak memory over one phase, sampled from its start until `stop`. */
export const startRuntimeProbe = (
  memorySampleMs = 100,
): { stop: () => RuntimeWindow } => {
  const histograms = EVENT_LOOP_RESOLUTIONS_MS.map((resolution) => {
    const h = monitorEventLoopDelay({ resolution });
    h.enable();
    return { resolution, h };
  });
  const memoryAtStart = readMemory();
  let memoryPeak = memoryAtStart;
  const timer = setInterval(() => {
    memoryPeak = peakOf(memoryPeak, readMemory());
  }, memorySampleMs);

  return {
    stop: () => {
      clearInterval(timer);
      memoryPeak = peakOf(memoryPeak, readMemory());
      return {
        eventLoopDelay: histograms.map(({ resolution, h }) => {
          h.disable();
          return {
            resolutionMs: resolution,
            count: h.count,
            meanMs: h.mean / NS_PER_MS,
            p50Ms: h.percentile(50) / NS_PER_MS,
            p99Ms: h.percentile(99) / NS_PER_MS,
            maxMs: h.max / NS_PER_MS,
          };
        }),
        memoryAtStart,
        memoryPeak,
      };
    },
  };
};

export interface ResolverFootprint {
  readonly pages: number;
  readonly loadMs: number;
  /** After a full gc, with the resolver still referenced. */
  readonly retained: MemoryFigures;
  /** Before any gc: the projection's documents are garbage but not yet collected. */
  readonly beforeGc: MemoryFigures;
  readonly retainedBytesPerPage: number;
}

/** What `loadBackfillLinkResolver()` costs the process over the pages currently seeded. */
export const measureResolverFootprint = async (
  pages: number,
): Promise<ResolverFootprint> => {
  const gc = obtainGc();
  gc();
  gc();
  const before = readMemory();
  const startedAt = performance.now();
  const resolver = await loadBackfillLinkResolver();
  const loadMs = performance.now() - startedAt;
  const beforeGc = minus(readMemory(), before);
  gc();
  gc();
  const retained = minus(readMemory(), before);
  // Keeps the resolver reachable until after the second reading.
  if (resolver('/perf-bf/never') != null) throw new Error('unexpected match');
  return {
    pages,
    loadMs,
    retained,
    beforeGc,
    retainedBytesPerPage: (retained.heapUsed + retained.external) / pages,
  };
};

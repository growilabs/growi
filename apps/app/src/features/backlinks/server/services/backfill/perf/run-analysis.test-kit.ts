import type { PacedRunTrace } from './paced-run.test-kit';
import { type Distribution, summarize } from './stats.test-kit';

export const checkpointGaps = (trace: PacedRunTrace): Distribution => {
  const marks = [...trace.checkpointAtMs, trace.wallMs];
  return summarize(marks.slice(1).map((at, k) => at - marks[k]));
};

/** Span 0 also carries the run setup, so page cycles start at span 1. */
export const pageCycles = (trace: PacedRunTrace): readonly number[] =>
  trace.busySpansMs.slice(1);

/** Cycle distribution per body profile; span k is page k because the walk follows seed order. */
export const cyclesByProfile = (
  trace: PacedRunTrace,
  profileByIndex: readonly string[],
): Record<string, Distribution> => {
  const groups = new Map<string, number[]>();
  trace.busySpansMs.forEach((span, k) => {
    if (k === 0) return;
    const name = profileByIndex[k] ?? 'unknown';
    const group = groups.get(name) ?? [];
    group.push(span);
    groups.set(name, group);
  });
  return Object.fromEntries(
    [...groups].map(([name, spans]) => [name, summarize(spans)]),
  );
};

export const meanRestOvershootMs = (trace: PacedRunTrace): number => {
  const n = trace.actualRestsMs.length;
  if (n === 0) return 0;
  const total = trace.actualRestsMs.reduce(
    (acc, actual, k) => acc + (actual - trace.requestedRestsMs[k]),
    0,
  );
  return total / n;
};

/**
 * Wall time the same page cycles would take at another duty and rate floor: each page costs
 * max(cycle × 100 / duty, 1000 / rate) plus the timer's overshoot. Charging the whole span (not
 * only the page's own work) slightly overstates checkpoint and batch-read pages.
 */
export const predictWallMs = (
  spans: readonly number[],
  dutyCyclePercent: number,
  maxPagesPerSecond: number,
  overshootMs: number,
): number =>
  spans.reduce(
    (acc, span) =>
      acc +
      Math.max((span * 100) / dutyCyclePercent, 1000 / maxPagesPerSecond) +
      overshootMs,
    0,
  );

export interface PacingPrediction {
  readonly dutyCyclePercent: number;
  readonly maxPagesPerSecond: number;
  readonly minutesForThisRun: number;
  readonly minutesPer45kPages: number;
}

export const predictionGrid = (
  trace: PacedRunTrace,
  duties: readonly number[],
  rates: readonly number[],
): PacingPrediction[] => {
  const overshoot = meanRestOvershootMs(trace);
  const pages = trace.busySpansMs.length;
  return duties.flatMap((duty) =>
    rates.map((rate) => {
      const ms = predictWallMs(trace.busySpansMs, duty, rate, overshoot);
      return {
        dutyCyclePercent: duty,
        maxPagesPerSecond: rate,
        minutesForThisRun: ms / 60_000,
        minutesPer45kPages: (ms / 60_000) * (45_000 / pages),
      };
    }),
  );
};

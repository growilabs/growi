export interface Distribution {
  readonly count: number;
  readonly mean: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly sum: number;
}

const EMPTY: Distribution = {
  count: 0,
  mean: 0,
  p50: 0,
  p95: 0,
  p99: 0,
  max: 0,
  sum: 0,
};

/** Nearest-rank percentiles over the samples. */
export const summarize = (samples: readonly number[]): Distribution => {
  if (samples.length === 0) return EMPTY;
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    mean: sum / sorted.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: sorted[sorted.length - 1],
    sum,
  };
};

const fixed = (value: number): string => value.toFixed(1);

export const formatDistribution = (d: Distribution): string =>
  `n ${d.count} mean ${fixed(d.mean)} p50 ${fixed(d.p50)} p95 ${fixed(d.p95)} p99 ${fixed(d.p99)} max ${fixed(d.max)}`;

export const MIB = 1024 * 1024;

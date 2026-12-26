import { type DatasetName, isDatasetName } from './perf-bodies.test-kit';

export interface RunSpec {
  readonly label: string;
  readonly dataset: DatasetName;
  readonly pages: number;
  /** `defaults`: the configured pacing; otherwise duty (%) and floor (pages/s). */
  readonly pacing:
    | 'defaults'
    | { readonly duty: number; readonly floor: number };
  /** Body cap in KiB; absent: the configured cap. */
  readonly capKiB?: number;
  readonly readsPerSecond: number;
}

/**
 * Parses `dataset:pages@pacing[/capKiB][#reads]`, e.g. `typical:45000@defaults`,
 * `tiny:10000@100/100000#0` or `tiny:300@defaults/192#0`.
 */
export const parseRuns = (spec: string, defaultReads: number): RunSpec[] =>
  spec.split(',').map((raw) => {
    const label = raw.trim();
    const match =
      /^(\w+):(\d+)@(?:(defaults)|(\d+)\/(\d+))(?:\/(\d+))?(?:#(\d+))?$/.exec(
        label,
      );
    if (
      match == null ||
      !isDatasetName(match[1]) ||
      Number(match[2]) < 2 ||
      match[6] === '0'
    ) {
      throw new Error(
        `run "${label}" must look like typical:45000@defaults, tiny:10000@100/100000#0 or tiny:300@defaults/192#0`,
      );
    }
    return {
      label,
      dataset: match[1],
      pages: Number(match[2]),
      pacing:
        match[3] != null
          ? 'defaults'
          : { duty: Number(match[4]), floor: Number(match[5]) },
      ...(match[6] != null && { capKiB: Number(match[6]) }),
      readsPerSecond: match[7] != null ? Number(match[7]) : defaultReads,
    };
  });

export const envWholeNumber = (name: string, fallback: number): number => {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name}="${process.env[name]}" is not a whole number`);
  }
  return value;
};

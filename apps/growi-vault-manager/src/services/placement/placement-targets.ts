import type { PlacementTarget } from './types.js';

export const targetKey = ({ namespace, filePath }: PlacementTarget): string =>
  `${namespace}\0${filePath}`;

export const isSubset = (
  targets: readonly PlacementTarget[],
  of: readonly PlacementTarget[],
): boolean => {
  const keys = new Set(of.map(targetKey));
  return targets.every((target) => keys.has(targetKey(target)));
};

export const sameTargets = (
  a: readonly PlacementTarget[],
  b: readonly PlacementTarget[],
): boolean => isSubset(a, b) && isSubset(b, a);

/** `a/b/c.md` -> `a`, `a/b`: the paths that must be folders for the target to be written. */
export const ancestorPaths = ({
  namespace,
  filePath,
}: PlacementTarget): PlacementTarget[] => {
  const segments = filePath.split('/');
  return segments.slice(1).map((_, depth) => ({
    namespace,
    filePath: segments.slice(0, depth + 1).join('/'),
  }));
};

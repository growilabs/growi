export interface RenameRange {
  readonly fromPath: string;
  readonly toPath: string;
}

/** Ancestors of the path, nearest last, excluding the root: '/a/b/c' -> ['/a', '/a/b']. */
export const ancestorPathsOf = (pagePath: string): string[] => {
  const segments = pagePath.split('/').filter((segment) => segment !== '');
  return segments
    .slice(0, -1)
    .map((_, i) => `/${segments.slice(0, i + 1).join('/')}`);
};

const isUnderPath = (pagePath: string, rootPath: string): boolean =>
  pagePath.startsWith(`${rootPath}/`);

/** True when the page is strictly under the rename's old path or new path. */
export const isUnderRenameRange = (
  pagePath: string,
  rename: RenameRange,
): boolean =>
  isUnderPath(pagePath, rename.fromPath) ||
  isUnderPath(pagePath, rename.toPath);

/**
 * The path plus what it reads as on the other side of each rename it is under:
 * '/a/x' under '/a' -> '/b' gives ['/a/x', '/b/x']. When a path is under both
 * sides (e.g. '/a' -> '/a/b'), the forward and the backward reading are both
 * returned because the page may currently sit at either.
 */
export const pathsAcrossRenames = (
  pagePath: string,
  renames: ReadonlyArray<RenameRange>,
): string[] => {
  const candidates = new Set<string>([pagePath]);
  for (const { fromPath, toPath } of renames) {
    if (isUnderPath(pagePath, fromPath)) {
      candidates.add(`${toPath}${pagePath.slice(fromPath.length)}`);
    }
    if (isUnderPath(pagePath, toPath)) {
      candidates.add(`${fromPath}${pagePath.slice(toPath.length)}`);
    }
  }
  return [...candidates];
};

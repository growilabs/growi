/**
 * Packages that break at runtime when two versions of them are loaded, because
 * they recognize each other's objects by class identity. See the
 * `editor-dependency-debugging` skill for the failures this has caused.
 */
const SINGLE_VERSION_PACKAGES = /^(?:@codemirror\/.+|@lezer\/.+|yjs)$/;

export type VersionSplit = {
  name: string;
  /** Each installed version with its dependents, fewest dependents first */
  versions: { version: string; dependents: string[] }[];
};

const stripPeers = (value: string): string => value.replace(/\(.*$/, '');

const unquote = (value: string): string => value.replace(/^'(.*)'$/, '$1');

/** `name -> version -> dependents`, for the packages that must be single. */
const collectVersions = (
  lockfile: string,
): Map<string, Map<string, Set<string>>> => {
  const found = new Map<string, Map<string, Set<string>>>();
  const add = (name: string, version: string, dependent?: string): void => {
    if (!SINGLE_VERSION_PACKAGES.test(name)) {
      return;
    }
    const versions = found.get(name) ?? new Map<string, Set<string>>();
    const dependents = versions.get(version) ?? new Set<string>();
    if (dependent != null) {
      dependents.add(dependent);
    }
    versions.set(version, dependents);
    found.set(name, versions);
  };

  let section = '';
  let owner = '';
  let dependency = '';
  for (const line of lockfile.split(/\r?\n/)) {
    const [, indent = '', key = '', value = ''] =
      line.match(/^( *)('[^']+'|[^\s':][^:]*):(?: (.*))?$/) ?? [];
    if (key === '') {
      continue;
    }
    if (indent.length === 0) {
      section = key;
    } else if (indent.length === 2) {
      owner = stripPeers(unquote(key));
      if (section === 'packages') {
        const at = owner.lastIndexOf('@');
        add(owner.slice(0, at), owner.slice(at + 1));
      }
    } else if (indent.length === 6 && section === 'importers') {
      dependency = unquote(key);
    } else if (indent.length === 6 && section === 'snapshots') {
      add(unquote(key), stripPeers(unquote(value)), owner);
    } else if (
      indent.length === 8 &&
      section === 'importers' &&
      key === 'version'
    ) {
      add(dependency, stripPeers(unquote(value)), owner);
    }
  }
  return found;
};

export const findVersionSplits = (lockfile: string): VersionSplit[] => {
  const found = collectVersions(lockfile);
  // Without this, a change in the lockfile format would make the check pass.
  if (found.size === 0) {
    throw new Error(
      'No CodeMirror, Lezer or Yjs package was found in the lockfile. Its format may have changed.',
    );
  }
  return [...found]
    .filter(([, versions]) => versions.size > 1)
    .map(([name, versions]) => ({
      name,
      // The version with the fewest dependents is usually the one to fix.
      versions: [...versions]
        .map(([version, dependents]) => ({
          version,
          dependents: [...dependents].sort(),
        }))
        .sort((x, y) => x.dependents.length - y.dependents.length),
    }));
};

export const formatVersionSplits = (splits: VersionSplit[]): string =>
  [
    'These packages must have a single version, or the editor breaks at runtime:',
    ...splits.flatMap(({ name, versions }) => [
      '',
      name,
      ...versions.map(
        ({ version, dependents }) =>
          `  ${version} <- ${dependents.join(', ') || '(no dependent)'}`,
      ),
    ]),
    '',
    'How to fix:',
    "  1. Run 'pnpm dedupe' at the repository root and commit pnpm-lock.yaml.",
    '  2. If two versions remain, the ranges of the dependents above do not overlap.',
    '     Update the dependent that holds the odd version, or align the ranges when',
    '     it is one of our own package.json files.',
  ].join('\n');

import { describe, expect, it } from 'vitest';

import { findVersionSplits, formatVersionSplits } from './single-version.ts';

const SINGLE = `lockfileVersion: '9.0'

importers:

  packages/editor:
    dependencies:
      '@codemirror/view':
        specifier: ^6.43.13
        version: 6.44.4
      yjs:
        specifier: ^13.6.19
        version: 13.6.19(patch_hash=77e3)

packages:

  '@codemirror/state@6.7.6':
    resolution: {integrity: sha512-eee==}

  '@codemirror/view@6.44.4':
    resolution: {integrity: sha512-aaa==}

  hono@4.13.17:
    resolution: {integrity: sha512-bbb==}

  hono@4.13.26:
    resolution: {integrity: sha512-ccc==}

  yjs@13.6.19:
    resolution: {integrity: sha512-ddd==}

snapshots:

  '@codemirror/state@6.7.6': {}

  '@codemirror/view@6.44.4':
    dependencies:
      style-mod: 4.1.5

  '@uiw/react-codemirror@4.23.8(@codemirror/view@6.44.4)(react@18.2.0)':
    dependencies:
      '@codemirror/view': 6.44.4

  hono@4.13.17: {}

  hono@4.13.26: {}

  yjs@13.6.19(patch_hash=77e3):
    dependencies:
      lib0: 0.2.108
`;

const SPLIT = SINGLE.replace(
  '  hono@4.13.17:\n    resolution: {integrity: sha512-bbb==}\n',
  "  '@codemirror/view@6.22.3':\n    resolution: {integrity: sha512-bbb==}\n",
).replace(
  '  hono@4.13.17: {}\n',
  `  some-plugin@1.0.0(react@18.2.0):
    dependencies:
      '@codemirror/view': 6.22.3
`,
);

describe('findVersionSplits', () => {
  it('ignores duplicates of packages that may have several versions', () => {
    expect(findVersionSplits(SINGLE)).toEqual([]);
  });

  it('reports each version with its dependents, the least used version first', () => {
    expect(findVersionSplits(SPLIT)).toEqual([
      {
        name: '@codemirror/view',
        versions: [
          { version: '6.22.3', dependents: ['some-plugin@1.0.0'] },
          {
            version: '6.44.4',
            dependents: ['@uiw/react-codemirror@4.23.8', 'packages/editor'],
          },
        ],
      },
    ]);
  });

  it.each([
    ['nothing is readable', 'lockfileVersion: 99\n'],
    ['keys are double-quoted', SPLIT.replaceAll("'", '"')],
    [
      'package keys start with a slash',
      SPLIT.replace(/^( {2}'?)(?=\S+@\d)/gm, '$1/'),
    ],
    [
      'the sections are renamed',
      SPLIT.replace('packages:\n\n', 'pkgs:\n\n').replace(
        'snapshots:',
        'graph:',
      ),
    ],
  ])('throws instead of missing a split when %s', (_, lockfile) => {
    expect(() => findVersionSplits(lockfile)).toThrow(
      /format may have changed/,
    );
  });
});

describe('formatVersionSplits', () => {
  it('names the dependent that brings in the other version', () => {
    expect(formatVersionSplits(findVersionSplits(SPLIT))).toContain(
      '6.22.3 <- some-plugin@1.0.0',
    );
  });
});

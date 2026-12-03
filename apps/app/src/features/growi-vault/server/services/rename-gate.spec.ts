import {
  ancestorPathsOf,
  isUnderRenameRange,
  pathsAcrossRenames,
  type RenameRange,
} from './rename-gate';

describe('ancestorPathsOf', () => {
  it('returns ancestors with the nearest last, excluding the root and the path itself', () => {
    expect(ancestorPathsOf('/a/b/c')).toEqual(['/a', '/a/b']);
    expect(ancestorPathsOf('/a/b')).toEqual(['/a']);
  });

  it('returns an empty list for a top-level page and for the root', () => {
    expect(ancestorPathsOf('/a')).toEqual([]);
    expect(ancestorPathsOf('/')).toEqual([]);
  });
});

describe('isUnderRenameRange', () => {
  const rename: RenameRange = { fromPath: '/a', toPath: '/b' };

  it('is true under either the old path or the new path', () => {
    expect(isUnderRenameRange('/a/x', rename)).toBe(true);
    expect(isUnderRenameRange('/b/x/y', rename)).toBe(true);
  });

  it('is false for the rename roots themselves and for unrelated paths', () => {
    expect(isUnderRenameRange('/a', rename)).toBe(false);
    expect(isUnderRenameRange('/b', rename)).toBe(false);
    expect(isUnderRenameRange('/c/x', rename)).toBe(false);
  });

  it('does not match a path that merely shares a name prefix', () => {
    expect(isUnderRenameRange('/ab/x', rename)).toBe(false);
    expect(isUnderRenameRange('/bb', rename)).toBe(false);
  });

  it('covers a rename to an ancestor (/a/b -> /a)', () => {
    const toAncestor: RenameRange = { fromPath: '/a/b', toPath: '/a' };
    expect(isUnderRenameRange('/a/x', toAncestor)).toBe(true);
    expect(isUnderRenameRange('/a/b/x', toAncestor)).toBe(true);
    expect(isUnderRenameRange('/a', toAncestor)).toBe(false);
  });

  it('covers a rename into its own descendant (/a -> /a/b)', () => {
    const intoSelf: RenameRange = { fromPath: '/a', toPath: '/a/b' };
    expect(isUnderRenameRange('/a/x', intoSelf)).toBe(true);
    expect(isUnderRenameRange('/a/b/x', intoSelf)).toBe(true);
    expect(isUnderRenameRange('/a/b', intoSelf)).toBe(true);
  });
});

describe('pathsAcrossRenames', () => {
  it('returns only the original path when no rename covers it', () => {
    expect(
      pathsAcrossRenames('/c/x', [{ fromPath: '/a', toPath: '/b' }]),
    ).toEqual(['/c/x']);
    expect(pathsAcrossRenames('/c/x', [])).toEqual(['/c/x']);
  });

  it('does not map a page at the rename root itself', () => {
    expect(
      pathsAcrossRenames('/a', [{ fromPath: '/a', toPath: '/b' }]),
    ).toEqual(['/a']);
  });

  describe('rename to another place (/a -> /b)', () => {
    const renames = [{ fromPath: '/a', toPath: '/b' }];

    it('maps old-side and new-side paths to the other side', () => {
      expect(pathsAcrossRenames('/a/x', renames)).toEqual(['/a/x', '/b/x']);
      expect(pathsAcrossRenames('/b/x/y', renames)).toEqual([
        '/b/x/y',
        '/a/x/y',
      ]);
    });

    it('ignores a path that only shares a name prefix', () => {
      expect(pathsAcrossRenames('/ab/x', renames)).toEqual(['/ab/x']);
    });
  });

  describe('rename to an ancestor (/a/b -> /a)', () => {
    const renames = [{ fromPath: '/a/b', toPath: '/a' }];

    it('maps a page that sat under the old path to the new path', () => {
      expect(pathsAcrossRenames('/a/b/x', renames)).toEqual([
        '/a/b/x',
        '/a/x',
        '/a/b/b/x',
      ]);
    });

    it('maps a page under the new path back to the old path', () => {
      expect(pathsAcrossRenames('/a/x', renames)).toEqual(['/a/x', '/a/b/x']);
    });
  });

  describe('rename into its own descendant (/a -> /a/b)', () => {
    const renames = [{ fromPath: '/a', toPath: '/a/b' }];

    it('maps a page outside the new path forward', () => {
      expect(pathsAcrossRenames('/a/x', renames)).toEqual(['/a/x', '/a/b/x']);
    });

    it('returns both the forward and the backward candidate for an ambiguous path', () => {
      expect(pathsAcrossRenames('/a/b/x', renames)).toEqual([
        '/a/b/x',
        '/a/b/b/x',
        '/a/x',
      ]);
    });
  });

  it('collects candidates from every rename without duplicates', () => {
    const renames = [
      { fromPath: '/a', toPath: '/b' },
      { fromPath: '/a', toPath: '/b' },
      { fromPath: '/a/x', toPath: '/c' },
    ];
    expect(pathsAcrossRenames('/a/x/y', renames)).toEqual([
      '/a/x/y',
      '/b/x/y',
      '/c/y',
    ]);
  });
});

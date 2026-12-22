import {
  formatTruncatedPagePath,
  type PagePathPart,
  parsePagePath,
  type TruncatedPagePath,
} from './format-truncated-page-path';

const format = (path: string, collapseLevel?: number): TruncatedPagePath =>
  formatTruncatedPagePath(parsePagePath(path), collapseLevel);

describe('parsePagePath', () => {
  it('sets the maximum collapse level to the number of ancestors', () => {
    expect(parsePagePath('/').maxCollapseLevel).toBe(0);
    expect(parsePagePath('/leaf').maxCollapseLevel).toBe(0);
    expect(parsePagePath('/a/leaf').maxCollapseLevel).toBe(1);
    expect(parsePagePath('/a/b/leaf').maxCollapseLevel).toBe(2);
    expect(parsePagePath('/a/b/c/d/leaf').maxCollapseLevel).toBe(4);
  });

  it('lists the ancestors root first, and none for the root', () => {
    expect(parsePagePath('/').ancestors).toEqual([]);
    expect(parsePagePath('/a/b/leaf').ancestors).toEqual(['a', 'b']);
  });

  it('keeps the given path as is while normalizing the full path', () => {
    const parsed = parsePagePath('/A/B/C/');

    expect(parsed.path).toBe('/A/B/C/');
    expect(parsed.fullPath).toBe('/A/B/C');
  });
});

describe('formatTruncatedPagePath', () => {
  describe('root paths', () => {
    it.each(['/', ''])('returns isRoot with empty parts for %p', (path) => {
      const result = format(path);

      expect(result.isRoot).toBe(true);
      expect(result.parts).toEqual([]);
      expect(result.fullPath).toBe('/');
    });
  });

  describe('short paths (units <= 3): every unit shown, no ellipsis', () => {
    it('shows only the page name for a single-unit path (/A)', () => {
      const result = format('/A');

      expect(result.isRoot).toBe(false);
      expect(result.parts).toEqual([
        { type: 'segment', text: 'A', isPageName: true },
      ]);
      expect(result.fullPath).toBe('/A');
    });

    it('shows one ancestor + page name for a two-unit path (/A/B)', () => {
      const result = format('/A/B');

      expect(result.parts).toEqual([
        { type: 'segment', text: 'A', isPageName: false },
        { type: 'segment', text: 'B', isPageName: true },
      ]);
      expect(result.fullPath).toBe('/A/B');
    });

    it('shows all three units for a three-unit path (/A/B/C)', () => {
      const result = format('/A/B/C');

      expect(result.parts).toEqual([
        { type: 'segment', text: 'A', isPageName: false },
        { type: 'segment', text: 'B', isPageName: false },
        { type: 'segment', text: 'C', isPageName: true },
      ]);
      // only the last segment is the page name
      expect(
        result.parts.filter((p) => p.type === 'segment' && p.isPageName),
      ).toHaveLength(1);
      // no ellipsis for short paths
      expect(result.parts.some((p) => p.type === 'ellipsis')).toBe(false);
    });
  });

  describe('level 0 with >= 4 units (page-path-truncation 1.1, 1.2): every ancestor shown, no ellipsis', () => {
    it('shows all ancestors for a four-unit path (/A/B/C/D)', () => {
      const result = format('/A/B/C/D');

      expect(result.parts).toEqual([
        { type: 'segment', text: 'A', isPageName: false },
        { type: 'segment', text: 'B', isPageName: false },
        { type: 'segment', text: 'C', isPageName: false },
        { type: 'segment', text: 'D', isPageName: true },
      ]);
      expect(result.fullPath).toBe('/A/B/C/D');
    });

    it('shows all ancestors for a deep path (/A/B/C/D/E/F/G)', () => {
      const result = format('/A/B/C/D/E/F/G');

      expect(result.parts.map((p) => p.type)).toEqual(Array(7).fill('segment'));
      expect(result.parts.map((p) => p.type === 'segment' && p.text)).toEqual([
        'A',
        'B',
        'C',
        'D',
        'E',
        'F',
        'G',
      ]);
    });
  });

  describe('date paths (page name determined by DevidedPagePath evalDatePath rule)', () => {
    it('bundles a trailing date as the page name when preceded by >= 2 ancestor segments', () => {
      // DevidedPagePath bundles /YYYY/MM/DD only when the ancestor part still
      // contains a slash (>= 2 segments). Here ancestors = [Projects, team, notes],
      // page name = '2024/01/01'.
      const result = format('/Projects/team/notes/2024/01/01');

      expect(result.parts).toEqual([
        { type: 'segment', text: 'Projects', isPageName: false },
        { type: 'segment', text: 'team', isPageName: false },
        { type: 'segment', text: 'notes', isPageName: false },
        { type: 'segment', text: '2024/01/01', isPageName: true },
      ]);
      expect(result.fullPath).toBe('/Projects/team/notes/2024/01/01');
      // The ancestor portion excludes the bundled date, so callers walking the
      // ancestors never see '2024' / '01' as ancestors.
      expect(
        parsePagePath('/Projects/team/notes/2024/01/01').ancestors,
      ).toEqual(['Projects', 'team', 'notes']);
    });

    it('does NOT bundle a trailing date when only one ancestor segment precedes it', () => {
      // Documents actual DevidedPagePath behavior: /notes/2024/01/01 leaves the
      // ancestor part '/notes' (single segment), so the date pattern does not match
      // and the last path element '01' becomes the page name. ancestors = [notes, 2024, 01].
      const result = format('/notes/2024/01/01');

      expect(result.parts).toEqual([
        { type: 'segment', text: 'notes', isPageName: false },
        { type: 'segment', text: '2024', isPageName: false },
        { type: 'segment', text: '01', isPageName: false },
        { type: 'segment', text: '01', isPageName: true },
      ]);
      expect(result.fullPath).toBe('/notes/2024/01/01');
      expect(parsePagePath('/notes/2024/01/01').ancestors).toEqual([
        'notes',
        '2024',
        '01',
      ]);
    });

    it('treats a short trailing-year path as two units without bundling (/notes/2024)', () => {
      const result = format('/notes/2024');

      expect(result.parts).toEqual([
        { type: 'segment', text: 'notes', isPageName: false },
        { type: 'segment', text: '2024', isPageName: true },
      ]);
    });

    it('page name text always matches DevidedPagePath.latter for a bundled date', () => {
      const result = format('/Projects/team/notes/2024/01/01');

      const lastPart = result.parts[result.parts.length - 1];
      expect(lastPart).toEqual({
        type: 'segment',
        text: '2024/01/01',
        isPageName: true,
      });
    });
  });

  describe('content preservation and normalization', () => {
    it('preserves long CJK segment content verbatim, even when folded', () => {
      const cjkPageName = 'データベース設計'.repeat(10);
      const result = format(`/A/B/C/${cjkPageName}`, 1);

      expect(result.parts).toEqual([
        { type: 'segment', text: 'A', isPageName: false },
        { type: 'ellipsis' },
        { type: 'segment', text: 'C', isPageName: false },
        { type: 'segment', text: cjkPageName, isPageName: true },
      ]);
    });

    it('preserves a long CJK ancestor verbatim in a short path', () => {
      const cjkAncestor = '親フォルダ'.repeat(10);
      const result = format(`/${cjkAncestor}/ページ`);

      expect(result.parts).toEqual([
        { type: 'segment', text: cjkAncestor, isPageName: false },
        { type: 'segment', text: 'ページ', isPageName: true },
      ]);
    });

    it('normalizes a trailing slash so /A/B/C/ behaves like /A/B/C', () => {
      const withTrailing = format('/A/B/C/');
      const withoutTrailing = format('/A/B/C');

      expect(withTrailing).toEqual(withoutTrailing);
      expect(withTrailing.fullPath).toBe('/A/B/C');
    });
  });

  describe("collapse levels (fold order: middle, parent's parent, 2nd, 1st, parent)", () => {
    const seg = (text: string, isPageName = false): PagePathPart => ({
      type: 'segment',
      text,
      isPageName,
    });
    const ELLIPSIS: PagePathPart = { type: 'ellipsis' };

    // Shapes per level, written as the design.md table: segments joined by ' ', '…' is the ellipsis.
    const toShape = (parts: readonly PagePathPart[]): string =>
      parts.map((p) => (p.type === 'ellipsis' ? '…' : p.text)).join(' ');

    it.each<[string, string[]]>([
      ['/a/leaf', ['a leaf', '… leaf']],
      ['/a/b/leaf', ['a b leaf', '… b leaf', '… leaf']],
      ['/a/b/c/leaf', ['a b c leaf', 'a … c leaf', '… c leaf', '… leaf']],
      [
        '/a/b/c/d/leaf',
        ['a b c d leaf', 'a b … d leaf', 'a … d leaf', '… d leaf', '… leaf'],
      ],
      [
        '/a/b/c/d/e/leaf',
        [
          'a b c d e leaf',
          'a b … d e leaf',
          'a b … e leaf',
          'a … e leaf',
          '… e leaf',
          '… leaf',
        ],
      ],
      [
        '/a/b/c/d/e/f/leaf',
        [
          'a b c d e f leaf',
          'a b … d e f leaf',
          'a b … e f leaf',
          'a b … f leaf',
          'a … f leaf',
          '… f leaf',
          '… leaf',
        ],
      ],
    ])('%s: shape at each level (page-path-truncation 3.2, 3.10)', (path, expectedShapes) => {
      expect(parsePagePath(path).maxCollapseLevel).toBe(
        expectedShapes.length - 1,
      );
      expectedShapes.forEach((expected, level) => {
        expect(toShape(format(path, level).parts)).toBe(expected);
      });
    });

    it('has a single-unit path with no level to fold', () => {
      expect(parsePagePath('/leaf').maxCollapseLevel).toBe(0);
      expect(format('/leaf').parts).toEqual([seg('leaf', true)]);
    });

    it.each(
      Array.from({ length: 12 }, (_, i) => i + 1),
    )('%i ancestors: at most one ellipsis and the tail kept at every level (page-path-truncation 3.3)', (count) => {
      const names = Array.from({ length: count }, (_, i) => `n${i}`);
      const parsed = parsePagePath(`/${names.join('/')}/leaf`);

      expect(parsed.maxCollapseLevel).toBe(count);
      // Each ancestor is folded exactly once over the whole fold order.
      expect([...parsed.foldOrder].sort((x, y) => x - y)).toEqual(
        names.map((_, i) => i),
      );

      for (let level = 0; level <= count; level++) {
        const { parts } = formatTruncatedPagePath(parsed, level);
        const ellipsisIndex = parts.findIndex((p) => p.type === 'ellipsis');
        const ellipsisCount = parts.filter((p) => p.type === 'ellipsis').length;

        expect(ellipsisCount).toBe(level === 0 ? 0 : 1);
        expect(parts[parts.length - 1]).toEqual(seg('leaf', true));

        if (level > 0) {
          const after = parts
            .slice(ellipsisIndex + 1, -1)
            .map((p) => (p.type === 'segment' ? p.text : '…'));
          expect(after).toEqual(names.slice(names.length - after.length));
        }
      }
      expect(formatTruncatedPagePath(parsed, count).parts).toEqual([
        ELLIPSIS,
        seg('leaf', true),
      ]);
    });

    it('returns empty parts for the root at any level', () => {
      const result = format('/', 2);

      expect(result.isRoot).toBe(true);
      expect(result.parts).toEqual([]);
    });

    it('keeps a bundled trailing date as the page name when folding', () => {
      const result = format('/Projects/team/notes/2024/01/01', 3);

      expect(result.parts).toEqual([ELLIPSIS, seg('2024/01/01', true)]);
    });

    it('clamps an out-of-range level into 0..maxCollapseLevel', () => {
      expect(format('/a/b/c/d/leaf', 99).parts).toEqual([
        ELLIPSIS,
        seg('leaf', true),
      ]);
      expect(format('/a/leaf', 5).parts).toEqual([ELLIPSIS, seg('leaf', true)]);
      expect(format('/a/b/c/d/leaf', -1).parts).toEqual([
        seg('a'),
        seg('b'),
        seg('c'),
        seg('d'),
        seg('leaf', true),
      ]);
      expect(format('/leaf', 3).parts).toEqual([seg('leaf', true)]);
    });

    it('treats a non-integer level as a whole level', () => {
      const base = format('/a/b/c/d/leaf', 0).parts;
      expect(format('/a/b/c/d/leaf', Number.NaN).parts).toEqual(base);
      expect(format('/a/b/c/d/leaf', 0.5).parts).toEqual(base);
      expect(format('/a/b/c/d/leaf', 1.5).parts).toEqual(
        format('/a/b/c/d/leaf', 1).parts,
      );
    });

    it('returns the base form when no level is given', () => {
      expect(format('/a/b/c/d/leaf')).toEqual(format('/a/b/c/d/leaf', 0));
    });
  });

  describe('purity', () => {
    it('returns the same output for the same input', () => {
      const first = format('/A/B/C/D');
      const second = format('/A/B/C/D');

      expect(first).toEqual(second);
    });
  });
});

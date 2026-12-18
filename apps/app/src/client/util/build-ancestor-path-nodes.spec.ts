import {
  type AncestorPathPlan,
  buildAncestorPathNodes,
} from './build-ancestor-path-nodes';
import { parsePagePath } from './format-truncated-page-path';

const build = (
  path: string,
  highlightedPath?: string | null,
  collapseLevel?: number,
): AncestorPathPlan =>
  buildAncestorPathNodes(parsePagePath(path), highlightedPath, collapseLevel);

describe('buildAncestorPathNodes', () => {
  describe('when the path is the root', () => {
    it.each(['/', ''])('returns no nodes for %j', (path) => {
      const result = build(path);

      expect(result.nodes).toEqual([]);
    });
  });

  describe('when the path has no ancestors (only a page name)', () => {
    it('returns no nodes', () => {
      const result = build('/A');

      expect(result.nodes).toEqual([]);
      expect(result.fullPath).toBe('/A');
    });
  });

  describe('when the unit count is 3 or fewer (no truncation)', () => {
    it('returns every ancestor as a link node, in root-to-leaf order', () => {
      const result = build('/A/B/C');

      expect(result.nodes).toEqual([
        { type: 'link', href: '/A', text: 'A' },
        { type: 'link', href: '/A/B', text: 'B' },
      ]);
      expect(result.fullPath).toBe('/A/B/C');
    });
  });

  describe('when the unit count is 4 or more at the base level', () => {
    it('returns every ancestor as a link node, without an ellipsis', () => {
      const result = build('/A/B/C/D');

      expect(result.nodes).toEqual([
        { type: 'link', href: '/A', text: 'A' },
        { type: 'link', href: '/A/B', text: 'B' },
        { type: 'link', href: '/A/B/C', text: 'C' },
      ]);
      expect(result.fullPath).toBe('/A/B/C/D');
    });
  });

  describe('when a highlightedPath is provided and the chain lengths match', () => {
    it("sets highlightedHtml only on the link nodes that carry a highlight, reflecting each node's own markup", () => {
      const result = build('/A/B/C/D', '/A/B/<em>C</em>/D');

      expect(result.nodes).toEqual([
        { type: 'link', href: '/A', text: 'A' },
        { type: 'link', href: '/A/B', text: 'B' },
        {
          type: 'link',
          href: '/A/B/C',
          text: 'C',
          highlightedHtml: '<em>C</em>',
        },
      ]);
    });

    it('sets highlightedHtml only on the segments that carry a highlight', () => {
      const result = build('/foo/bar/baz', '/<em>foo</em>/bar/baz');

      expect(result.nodes).toEqual([
        {
          type: 'link',
          href: '/foo',
          text: 'foo',
          highlightedHtml: '<em>foo</em>',
        },
        { type: 'link', href: '/foo/bar', text: 'bar' },
      ]);
    });
  });

  describe('when the highlight markup contains a "/" of its own', () => {
    it('renders only the segments whose <em> is cut by a "/" as plain text', () => {
      const result = build(
        '/A/B/C/D',
        "/A/<em class='highlighted-keyword'>B/C</em>/D",
      );

      expect(result.nodes).toEqual([
        { type: 'link', href: '/A', text: 'A' },
        { type: 'link', href: '/A/B', text: 'B' },
        { type: 'link', href: '/A/B/C', text: 'C' },
      ]);
    });

    it('keeps an ancestor highlight on a date-suffixed path', () => {
      // The `/` of `</em>` used to be picked up by the date-bundling regex,
      // desyncing the highlighted chain and dropping every ancestor highlight.
      const result = build(
        '/daily/2024/01/02',
        "/<em class='highlighted-keyword'>daily</em>/2024/01/02",
      );

      expect(result.nodes).toEqual([
        {
          type: 'link',
          href: '/daily',
          text: 'daily',
          highlightedHtml: "<em class='highlighted-keyword'>daily</em>",
        },
        { type: 'link', href: '/daily/2024', text: '2024' },
        { type: 'link', href: '/daily/2024/01', text: '01' },
      ]);
    });
  });

  describe('when a collapse level is given', () => {
    it.each([
      {
        path: '/A/B/C/D',
        level: 1,
        expected: [
          { type: 'link', href: '/A', text: 'A' },
          { type: 'ellipsis' },
          { type: 'link', href: '/A/B/C', text: 'C' },
        ],
      },
      {
        path: '/A/B/C/D',
        level: 2,
        expected: [
          { type: 'ellipsis' },
          { type: 'link', href: '/A/B/C', text: 'C' },
        ],
      },
      { path: '/A/B/C/D', level: 3, expected: [{ type: 'ellipsis' }] },
      {
        path: '/A/B/C',
        level: 1,
        expected: [
          { type: 'ellipsis' },
          { type: 'link', href: '/A/B', text: 'B' },
        ],
      },
      { path: '/A/B/C', level: 2, expected: [{ type: 'ellipsis' }] },
      { path: '/A/B', level: 1, expected: [{ type: 'ellipsis' }] },
      {
        path: '/daily/2024/01/02',
        level: 1,
        expected: [
          { type: 'link', href: '/daily', text: 'daily' },
          { type: 'ellipsis' },
          { type: 'link', href: '/daily/2024/01', text: '01' },
        ],
      },
    ])('folds $path at level $level, keeping each survivor linked to its own ancestor', ({
      path,
      level,
      expected,
    }) => {
      const result = build(path, null, level);

      expect(result.nodes).toEqual(expected);
      expect(result.fullPath).toBe(path);
    });

    it('keeps the highlight on the surviving parent and drops it with the folded ancestors', () => {
      const result = build('/foo/bar/baz', '/<em>foo</em>/<em>bar</em>/baz', 1);

      expect(result.nodes).toEqual([
        { type: 'ellipsis' },
        {
          type: 'link',
          href: '/foo/bar',
          text: 'bar',
          highlightedHtml: '<em>bar</em>',
        },
      ]);
    });

    describe('when the ellipsis comes after the 2nd ancestor', () => {
      // Six ancestors a..f; fold order is c, d, e, b, a, f.
      const path = '/a/b/c/d/e/f/leaf';
      const a = { type: 'link', href: '/a', text: 'a' };
      const b = { type: 'link', href: '/a/b', text: 'b' };
      const d = { type: 'link', href: '/a/b/c/d', text: 'd' };
      const e = { type: 'link', href: '/a/b/c/d/e', text: 'e' };
      const f = { type: 'link', href: '/a/b/c/d/e/f', text: 'f' };

      it.each([
        { level: 1, expected: [a, b, { type: 'ellipsis' }, d, e, f] },
        { level: 2, expected: [a, b, { type: 'ellipsis' }, e, f] },
        { level: 3, expected: [a, b, { type: 'ellipsis' }, f] },
      ])('links each survivor to its own ancestor at level $level', ({
        level,
        expected,
      }) => {
        const result = build(path, null, level);

        expect(result.nodes).toEqual(expected);
      });

      it.each([
        {
          level: 1,
          expected: [
            a,
            b,
            { type: 'ellipsis' },
            d,
            { ...e, highlightedHtml: '<em>e</em>' },
            f,
          ],
        },
        {
          level: 2,
          expected: [
            a,
            b,
            { type: 'ellipsis' },
            { ...e, highlightedHtml: '<em>e</em>' },
            f,
          ],
        },
      ])('keeps the highlight on the surviving ancestor it belongs to at level $level', ({
        level,
        expected,
      }) => {
        const result = build(path, '/a/b/c/d/<em>e</em>/f/leaf', level);

        expect(result.nodes).toEqual(expected);
      });

      it('drops the highlight of a folded ancestor without shifting it onto a survivor', () => {
        const result = build(path, '/a/b/<em>c</em>/d/e/f/leaf', 3);

        expect(result.nodes).toEqual([a, b, { type: 'ellipsis' }, f]);
      });
    });

    it('treats a level beyond the maximum as the maximum', () => {
      const result = build('/A/B/C/D', null, 5);

      expect(result.nodes).toEqual([{ type: 'ellipsis' }]);
    });

    it.each(['/', '/A'])('still returns no nodes for %j', (path) => {
      const result = build(path, null, 1);

      expect(result.nodes).toEqual([]);
    });
  });

  describe('ancestor hrefs', () => {
    it('percent-encodes non-ASCII characters and spaces', () => {
      const result = build('/日本語/a b/leaf');

      expect(result.nodes).toEqual([
        { type: 'link', href: '/%E6%97%A5%E6%9C%AC%E8%AA%9E', text: '日本語' },
        {
          type: 'link',
          href: '/%E6%97%A5%E6%9C%AC%E8%AA%9E/a%20b',
          text: 'a b',
        },
      ]);
    });

    it('keeps the "/" before a segment that starts with "&"', () => {
      const result = build('/A/&B/leaf');

      expect(result.nodes).toEqual([
        { type: 'link', href: '/A', text: 'A' },
        { type: 'link', href: '/A/&B', text: '&B' },
      ]);
    });
  });

  describe('fullPath', () => {
    it('always includes the page name, delegating to formatTruncatedPagePath', () => {
      const result = build('/A/B/C/D');

      expect(result.fullPath).toBe('/A/B/C/D');
    });
  });

  // `</` in a plain path is a literal (only `</em>` in highlight markup is not a
  // separator), so every "/" still splits an ancestor segment.
  describe('when an ancestor segment ends with "<"', () => {
    it('links every ancestor to its own prefix without throwing', () => {
      const result = build('/a</b/c');

      expect(result.nodes).toEqual([
        { type: 'link', href: encodeURI('/a<'), text: 'a<' },
        { type: 'link', href: encodeURI('/a</b'), text: 'b' },
      ]);
    });

    it('keeps the parent linked to its own prefix when truncated', () => {
      const result = build('/x</y/z/w/leaf', null, 2);

      expect(result.nodes).toEqual([
        { type: 'link', href: encodeURI('/x<'), text: 'x<' },
        { type: 'ellipsis' },
        { type: 'link', href: encodeURI('/x</y/z/w'), text: 'w' },
      ]);
    });
  });
});

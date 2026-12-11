import { toElasticSearchResult } from '~/server/service/search/page-search-item';

import {
  alignHighlightedPathSegments,
  buildHighlightedPageName,
} from './align-highlighted-path-segments';

// The markup Elasticsearch + the server-side FilterXSS actually produce.
const em = (text: string): string =>
  `<em class="highlighted-keyword">${text}</em>`;

// What the search API really answers for a page path Elasticsearch highlighted:
// the hit's raw highlight (`[...]` marks a hit) run through the server's own sanitizer.
const serverHighlightedPath = (pathWithHits: string): string => {
  const esHighlight = pathWithHits
    .replaceAll('[', "<em class='highlighted-keyword'>")
    .replaceAll(']', '</em>');
  const { highlightedPath } = toElasticSearchResult(
    { 'path.en': [esHighlight] },
    false,
  );
  if (highlightedPath == null) {
    throw new Error('the server answered no highlighted path');
  }
  return highlightedPath;
};

describe('alignHighlightedPathSegments', () => {
  it('pairs each segment with its own highlight markup, root-first', () => {
    const result = alignHighlightedPathSegments(
      '/foo/bar/foo',
      `/${em('foo')}/bar/${em('foo')}`,
    );

    expect(result).toEqual([em('foo'), 'bar', em('foo')]);
  });

  it('does not treat the "/" of a closing </em> as a path separator', () => {
    const result = alignHighlightedPathSegments(
      '/A/B/C/D/E',
      `/${em('A')}/B/${em('C')}/D/${em('E')}`,
    );

    expect(result).toEqual([em('A'), 'B', em('C'), 'D', em('E')]);
  });

  it('keeps multiple highlights and surrounding text within one segment', () => {
    const result = alignHighlightedPathSegments(
      '/A & B/memo',
      `/${em('A')} & ${em('B')}/memo`,
    );

    expect(result).toEqual([`${em('A')} &amp; ${em('B')}`, 'memo']);
  });

  it('falls back to plain text only for segments whose highlight crosses a "/"', () => {
    const result = alignHighlightedPathSegments('/A/B/C', `/A/${em('B/C')}`);

    expect(result).toEqual(['A', undefined, undefined]);
  });

  it('falls back to plain text everywhere when the segment counts differ', () => {
    const result = alignHighlightedPathSegments('/A/B/C', `/${em('A')}/B`);

    expect(result).toEqual([undefined, undefined, undefined]);
  });

  it('falls back to plain text for a segment whose text differs from the path', () => {
    const result = alignHighlightedPathSegments('/A/B', `/${em('A')}/X`);

    expect(result).toEqual([em('A'), undefined]);
  });

  it('keeps the highlight of an ancestor whose name the server escaped', () => {
    const result = alignHighlightedPathSegments(
      '/A<B>/memo',
      serverHighlightedPath('/[A]<B>/memo'),
    );

    expect(result).toEqual([`${em('A')}&lt;B&gt;`, 'memo']);
  });

  it('keeps the highlight whichever characters the markup escapes', () => {
    const result = alignHighlightedPathSegments(
      `/Q&A "it's"/memo`,
      `/${em('Q')}&amp;A &quot;it&#39;s&#x22;/memo`,
    );

    expect(result).toEqual([`${em('Q')}&amp;A &quot;it&#39;s&quot;`, 'memo']);
  });

  it('falls back to plain text for a segment whose highlight is never closed', () => {
    const result = alignHighlightedPathSegments(
      '/A/B',
      '/A/<em class="highlighted-keyword">B',
    );

    expect(result).toEqual(['A', undefined]);
  });

  it.each([
    undefined,
    null,
    '',
  ])('returns no markup when highlightedPath is %j', (highlightedPath) => {
    expect(alignHighlightedPathSegments('/A/B', highlightedPath)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('returns no segments for the root path', () => {
    expect(alignHighlightedPathSegments('/', '/')).toEqual([]);
  });
});

describe('buildHighlightedPageName', () => {
  it('returns the highlighted page name even when an ancestor is also highlighted', () => {
    expect(
      buildHighlightedPageName(
        '/foo/bar/foo',
        `/${em('foo')}/bar/${em('foo')}`,
      ),
    ).toBe(em('foo'));
  });

  it('bundles a trailing date and keeps the highlight inside it', () => {
    expect(
      buildHighlightedPageName(
        '/daily/memo/2024/01/02',
        `/daily/memo/2024/01/${em('02')}`,
      ),
    ).toBe(`2024/01/${em('02')}`);
  });

  it('keeps the bundled date intact when an ancestor of a date path is highlighted', () => {
    expect(
      buildHighlightedPageName(
        '/daily/memo/2024/01/02',
        `/${em('daily')}/memo/2024/01/02`,
      ),
    ).toBe('2024/01/02');
  });

  it('falls back to the plain page name when its highlight crosses a "/"', () => {
    expect(buildHighlightedPageName('/A/B/C', `/A/${em('B/C')}`)).toBe('C');
  });

  it('returns the plain page name when there is no highlight', () => {
    expect(buildHighlightedPageName('/A/B/2024/01/15')).toBe('2024/01/15');
  });

  it('returns "/" for the root path', () => {
    expect(buildHighlightedPageName('/')).toBe('/');
  });

  describe('with the highlighted path the server answers (the result is injected as HTML)', () => {
    it.each([
      {
        name: 'a page name containing "<" and ">"',
        path: '/foo/A<B>',
        hits: '/foo/[A]<B>',
        expected: `${em('A')}&lt;B&gt;`,
      },
      {
        name: 'a page name containing "&" and quotes',
        path: `/foo/Q&A "it's"`,
        hits: `/foo/[Q]&A "it's"`,
        expected: `${em('Q')}&amp;A &quot;it&#39;s&quot;`,
      },
      {
        name: 'a page name containing a literal "&amp;"',
        path: '/foo/A&amp;B',
        hits: '/foo/[A]&amp;B',
        expected: `${em('A')}&amp;amp;B`,
      },
      {
        name: 'a page name containing a literal "&lt;" next to a real "<"',
        path: '/foo/A&lt;<B',
        hits: '/foo/A&lt;<[B]',
        expected: `A&amp;lt;&lt;${em('B')}`,
      },
      {
        name: 'a page name containing a literal "<em>"',
        path: '/foo/a<em>b',
        hits: '/foo/a<em>[b]',
        expected: `a&lt;em&gt;${em('b')}`,
      },
      {
        name: 'a page name containing a literal "<em>" after the hit',
        path: '/foo/a<em>b',
        hits: '/foo/[a]<em>b',
        expected: `${em('a')}&lt;em&gt;b`,
      },
    ])('shows $name as is, with its highlight', ({ path, hits, expected }) => {
      expect(buildHighlightedPageName(path, serverHighlightedPath(hits))).toBe(
        expected,
      );
    });
  });

  describe('when a highlight is given (the result is injected as HTML)', () => {
    it('escapes the plain page name it falls back to', () => {
      // The server-sanitized highlight drops the raw tag, so alignment fails
      // and the plain (unsanitized) page name is used instead.
      expect(
        buildHighlightedPageName(
          '/x/<img src=x onerror=alert(1)>',
          `/${em('x')}/`,
        ),
      ).toBe('&lt;img src=x onerror=alert(1)&gt;');
    });

    it('escapes a page name that carries no highlight of its own (only an ancestor is highlighted)', () => {
      // The server leaves "&lt;" as is, so the segment equals the plain text
      // and would otherwise be injected unescaped.
      expect(buildHighlightedPageName('/A/x&lt;y', `/${em('A')}/x&lt;y`)).toBe(
        'x&amp;lt;y',
      );
    });

    it('escapes "&" and quotes in the fallback page name', () => {
      expect(
        buildHighlightedPageName(`/A/B/Q&A "it's"`, `/A/${em('B/Q')}&A`),
      ).toBe('Q&amp;A &quot;it&#39;s&quot;');
    });
  });

  it('does not escape the plain page name when no highlight is given (rendered as text)', () => {
    expect(buildHighlightedPageName('/A/Q&A <b>')).toBe('Q&A <b>');
  });
});

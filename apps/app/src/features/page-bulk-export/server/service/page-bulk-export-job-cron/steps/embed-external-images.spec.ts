import path from 'node:path';

import { createBulkExportMarkdownRenderer } from '../markdown';
import { ASSETS_DIRNAME } from './bulk-export-assets';
import {
  findExternalImageUrls,
  rewriteExternalImageSrcs,
} from './embed-external-images';

const hrefsOf = (html: string): string[] =>
  findExternalImageUrls(html).map((url) => url.href);

const OUTPUT_DIR = path.join(path.sep, 'tmp', 'job', 'html');
const FILE_OUTPUT_PATH = path.join(OUTPUT_DIR, 'a', 'b.html');
const ASSET_PATH = path.join(OUTPUT_DIR, ASSETS_DIRNAME, 'ext-0123.png');
const ASSET_HREF = `../${ASSETS_DIRNAME}/ext-0123.png`;

describe('findExternalImageUrls', () => {
  it('decodes character references in src before parsing it as a URL', () => {
    // Shape emitted by the bulk-export renderer for `?x=1&y=2&q="z"`
    const html =
      '<p><img src="https://example.com/a.png?x=1&#x26;y=2&#x26;q=%22z%22" alt="a"></p>' +
      '<img src="https://example.com/&#x41;&#66;.png?k=1&amp;v=&quot;&lt;&gt;&apos;">';

    expect(hrefsOf(html)).toEqual([
      'https://example.com/a.png?x=1&y=2&q=%22z%22',
      'https://example.com/AB.png?k=1&v=%22%3C%3E%27',
    ]);
  });

  it('keeps out-of-range numeric references as written instead of throwing', () => {
    const html =
      '<img src="https://example.com/a.png?h=&#x110000;">' +
      `<img src="https://example.com/b.png?d=&#${'9'.repeat(400)};">`;

    expect(hrefsOf(html)).toEqual([
      'https://example.com/a.png?h=&#x110000;',
      `https://example.com/b.png?d=&#${'9'.repeat(400)};`,
    ]);
  });

  it('reads `>` inside an attribute value as part of the tag', () => {
    const html =
      '<img alt="x > y" src="https://example.com/after-gt.png" width="10">';

    expect(hrefsOf(html)).toEqual(['https://example.com/after-gt.png']);
  });

  it('returns only src, never srcset or other elements', () => {
    const html =
      '<picture><source srcset="https://example.com/source.png">' +
      '<img srcset="https://example.com/srcset.png 2x" data-src="https://example.com/data.png" src="https://example.com/src.png">' +
      '</picture><a href="https://example.com/link.png">x</a>';

    expect(hrefsOf(html)).toEqual(['https://example.com/src.png']);
  });

  it('ignores schemes other than http/https and values that do not parse', () => {
    const html =
      '<img src="data:image/png;base64,AAAA">' +
      '<img src="ftp://example.com/a.png">' +
      '<img src="javascript:alert(1)">' +
      '<img src="../_bulk-export-assets/0123456789abcdef01234567.png">' +
      '<img src="/attachment/0123456789abcdef01234567">' +
      '<img src="https://">' +
      '<img src="http://example.com/ok.png">';

    expect(hrefsOf(html)).toEqual(['http://example.com/ok.png']);
  });

  it('returns each URL once, in order of first appearance', () => {
    const html =
      '<img src="https://example.com/b.png">' +
      '<img src="https://example.com/a.png">' +
      '<img src="https://EXAMPLE.com/b.png">';

    expect(hrefsOf(html)).toEqual([
      'https://example.com/b.png',
      'https://example.com/a.png',
    ]);
  });

  it('does not start a tag inside another attribute value', () => {
    // Shape emitted for `[link](https://a.example/ "<img ")` followed by an image
    // A match starting at that title would pair the quotes wrongly and end at
    // the `>` inside the next `alt`, swallowing the real image
    const html =
      '<p><a href="https://a.example/" title="<img ">link</a></p>\n' +
      '<p>He said "hi" then <img alt="x > y" src="https://example.com/real.png"> ok</p>';

    expect(hrefsOf(html)).toEqual(['https://example.com/real.png']);
  });

  it('does not take `src=` inside another attribute value', () => {
    const html =
      '<img alt=" src=" title="a src=&#x22;https://evil.example/x.png&#x22;" src="https://example.com/real.png">';

    expect(hrefsOf(html)).toEqual(['https://example.com/real.png']);
  });

  it('ignores `<img` written as text', () => {
    const html =
      '<pre><code class="language-html">&#x3C;img src="https://example.com/code.png">\n</code></pre>';

    expect(hrefsOf(html)).toEqual([]);
  });

  it('reads the HTML the bulk-export renderer actually emits', async () => {
    const renderer = createBulkExportMarkdownRenderer();
    const md = [
      '![a<b>"c](https://example.com/a.png?x=1&y=2 "t>itle")',
      '',
      '<img alt="x > y" src="https://example.com/raw.png?x=1&amp;y=2" srcset="https://example.com/c.png 2x">',
      '',
      '![idn](https://例え.jp/画像.png)',
      '',
      '`<img src="https://example.com/inline-code.png">`',
    ].join('\n');

    const html = await renderer.renderToHtml(md, '_bulk-export.css');

    expect(hrefsOf(html)).toEqual([
      'https://example.com/a.png?x=1&y=2',
      'https://example.com/raw.png?x=1&y=2',
      'https://xn--r8jz45g.jp/%E7%94%BB%E5%83%8F.png',
    ]);
  });
});

describe('rewriteExternalImageSrcs', () => {
  it('rewrites a src with character references to the relative asset path', () => {
    const html =
      '<p><img src="https://example.com/a.png?x=1&#x26;y=2" alt="a"></p>';
    const assetPathByHref = new Map([
      ['https://example.com/a.png?x=1&y=2', ASSET_PATH],
    ]);

    expect(
      rewriteExternalImageSrcs(html, assetPathByHref, FILE_OUTPUT_PATH),
    ).toBe(`<p><img src="${ASSET_HREF}" alt="a"></p>`);
  });

  it('rewrites src when another attribute value contains `>`', () => {
    const html =
      '<img alt="x > y" src="https://example.com/a.png" title="<b>">';
    const assetPathByHref = new Map([
      ['https://example.com/a.png', ASSET_PATH],
    ]);

    expect(
      rewriteExternalImageSrcs(html, assetPathByHref, FILE_OUTPUT_PATH),
    ).toBe(`<img alt="x > y" src="${ASSET_HREF}" title="<b>">`);
  });

  it('changes only src, leaving srcset and other elements as they are', () => {
    const rest =
      '<picture><source srcset="https://example.com/a.png">' +
      '<img srcset="https://example.com/a.png 2x" data-src="https://example.com/a.png" src="';
    const html = `${rest}https://example.com/a.png"></picture><a href="https://example.com/a.png">x</a>`;
    const assetPathByHref = new Map([
      ['https://example.com/a.png', ASSET_PATH],
    ]);

    expect(
      rewriteExternalImageSrcs(html, assetPathByHref, FILE_OUTPUT_PATH),
    ).toBe(
      `${rest}${ASSET_HREF}"></picture><a href="https://example.com/a.png">x</a>`,
    );
  });

  it('leaves images that are not in the mapping unchanged', () => {
    const html =
      '<img src="https://example.com/a.png">' +
      '<img alt="x > y" src="https://example.com/not-embedded.png?x=1&#x26;y=2">' +
      '<img src="https://example.com/a.png">';
    const assetPathByHref = new Map([
      ['https://example.com/a.png', ASSET_PATH],
    ]);

    expect(
      rewriteExternalImageSrcs(html, assetPathByHref, FILE_OUTPUT_PATH),
    ).toBe(
      `<img src="${ASSET_HREF}">` +
        '<img alt="x > y" src="https://example.com/not-embedded.png?x=1&#x26;y=2">' +
        `<img src="${ASSET_HREF}">`,
    );
  });

  it('matches a src written differently but normalizing to the same URL', () => {
    const html = '<img src="https://EXAMPLE.com:443/a.png">';
    const assetPathByHref = new Map([
      ['https://example.com/a.png', ASSET_PATH],
    ]);

    expect(
      rewriteExternalImageSrcs(html, assetPathByHref, FILE_OUTPUT_PATH),
    ).toBe(`<img src="${ASSET_HREF}">`);
  });

  it('does not rewrite `src=` text inside another attribute value', () => {
    const html =
      '<p><a title="<img ">x</a> <img alt="x > y" title=" src=" src="https://example.com/a.png"></p>';
    const assetPathByHref = new Map([
      ['https://example.com/a.png', ASSET_PATH],
    ]);

    expect(
      rewriteExternalImageSrcs(html, assetPathByHref, FILE_OUTPUT_PATH),
    ).toBe(
      `<p><a title="<img ">x</a> <img alt="x > y" title=" src=" src="${ASSET_HREF}"></p>`,
    );
  });

  it('keeps the new src a single well-formed attribute value', () => {
    const html = '<img src="https://example.com/a.png">';
    const assetPathByHref = new Map([
      [
        'https://example.com/a.png',
        path.join(OUTPUT_DIR, ASSETS_DIRNAME, 'a&b"c.png'),
      ],
    ]);

    // toRelativeHref percent-encodes `&` and `"`; the result must still be a
    // single well-formed attribute value
    const result = rewriteExternalImageSrcs(
      html,
      assetPathByHref,
      FILE_OUTPUT_PATH,
    );
    expect(result).toBe(`<img src="../${ASSETS_DIRNAME}/a%26b%22c.png">`);
  });

  it('returns the HTML unchanged when the mapping is empty', () => {
    const html = '<img src="https://example.com/a.png">';

    expect(rewriteExternalImageSrcs(html, new Map(), FILE_OUTPUT_PATH)).toBe(
      html,
    );
  });
});

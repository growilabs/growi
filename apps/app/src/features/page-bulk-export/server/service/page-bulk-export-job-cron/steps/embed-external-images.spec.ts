import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import type { FetchRejectReason } from '../../external-image';
import { createBulkExportMarkdownRenderer } from '../markdown';
import { ASSETS_DIRNAME, toExternalAssetFileName } from './bulk-export-assets';
import {
  type FetchExternalImage,
  findExternalImageUrls,
  rewriteExternalImageSrcs,
  type SaveExternalImageOptions,
  saveExternalImage,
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

describe('saveExternalImage', () => {
  const HOST = 'images.example.com';
  const IMAGE_URL = new URL(`https://${HOST}/a.png?token=x`);
  let assetsDir: string;

  beforeEach(async () => {
    const outputDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'embed-external-images-spec-'),
    );
    assetsDir = path.join(outputDir, ASSETS_DIRNAME);
  });

  afterEach(async () => {
    await fs.promises.rm(path.dirname(assetsDir), {
      recursive: true,
      force: true,
    });
  });

  /** Fetch that answers 2xx with `body` and the raw `contentType`. */
  const respondWith =
    (contentType: string, body: Readable): FetchExternalImage =>
    async () => ({ ok: true, contentType, body, host: HOST });

  /** Fetch that settles only by rejecting with `signal.reason`, as `fetchImage` does. */
  const neverResponding: FetchExternalImage = (_url, signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
    });

  const save = (overrides: Partial<SaveExternalImageOptions>) =>
    saveExternalImage(IMAGE_URL, {
      assetsDir,
      maxBytes: 1024,
      remainingTotalBytes: 1024 * 1024,
      timeoutMs: 10_000,
      jobSignal: new AbortController().signal,
      fetchImage: respondWith('image/png', Readable.from([Buffer.from('x')])),
      ...overrides,
    });

  /** Files left in the assets dir, `.part` files included. */
  const filesLeft = async (): Promise<string[]> =>
    fs.promises.readdir(assetsDir).catch(() => []);

  const bytesOf = (size: number): Buffer => Buffer.alloc(size, 0x61);

  /**
   * Records an 'error' event emitted while nothing listens to it, instead of
   * throwing it as an uncaught exception (which Vitest does not surface here).
   */
  class UnobservedErrorRecorder extends Readable {
    readonly unobservedErrors: unknown[] = [];

    override emit(event: string | symbol, ...args: unknown[]): boolean {
      if (event === 'error' && this.listenerCount('error') === 0) {
        this.unobservedErrors.push(args[0]);
        return false;
      }
      return super.emit(event, ...args);
    }
  }

  describe('content types', () => {
    it.each([
      ['image/png', '.png'],
      ['image/jpeg', '.jpg'],
      ['image/gif', '.gif'],
      ['image/webp', '.webp'],
      ['image/avif', '.avif'],
      ['image/bmp', '.bmp'],
      ['image/svg+xml', '.svg'],
      ['Image/SVG+XML; charset=utf-8', '.svg'],
    ])('saves a %s response as an %s asset', async (contentType, extension) => {
      const content = Buffer.from(`<content of ${contentType}>`);

      const result = await save({
        fetchImage: respondWith(contentType, Readable.from([content])),
      });

      const fileName = toExternalAssetFileName(IMAGE_URL.href, contentType);
      expect(fileName).toBeDefined();
      expect(result).toEqual({
        ok: true,
        filePath: path.join(assetsDir, fileName ?? ''),
        bytes: content.length,
      });
      expect(path.extname(fileName ?? '')).toBe(extension);
      expect(
        await fs.promises.readFile(path.join(assetsDir, fileName ?? '')),
      ).toEqual(content);
      expect(await filesLeft()).toEqual([fileName]);
    });

    it.each([
      'text/html',
      'application/octet-stream',
      '',
    ])('rejects a %j response, discarding its body', async (contentType) => {
      const body = Readable.from([Buffer.from('<html></html>')]);

      const result = await save({ fetchImage: respondWith(contentType, body) });

      expect(result).toEqual({
        ok: false,
        reason: 'unsupported_type',
        host: HOST,
      });
      expect(body.destroyed).toBe(true);
      expect(await filesLeft()).toEqual([]);
    });
  });

  describe('size limits', () => {
    it('saves an image of exactly the per-image limit', async () => {
      const result = await save({
        maxBytes: 10,
        fetchImage: respondWith(
          'image/png',
          Readable.from([bytesOf(4), bytesOf(6)]),
        ),
      });

      expect(result).toMatchObject({ ok: true, bytes: 10 });
    });

    it('drops an image over the per-image limit by the bytes received, leaving no file', async () => {
      // A fetch result carries no length: only the bytes actually received count
      const result = await save({
        maxBytes: 10,
        fetchImage: respondWith(
          'image/png',
          Readable.from([bytesOf(4), bytesOf(4), bytesOf(3)]),
        ),
      });

      expect(result).toEqual({ ok: false, reason: 'too_large', host: HOST });
      expect(await filesLeft()).toEqual([]);
    });

    it('saves an image of exactly the remaining total', async () => {
      const result = await save({
        maxBytes: 100,
        remainingTotalBytes: 10,
        fetchImage: respondWith('image/png', Readable.from([bytesOf(10)])),
      });

      expect(result).toMatchObject({ ok: true, bytes: 10 });
    });

    it('drops an image over the remaining total as limit_total, leaving no file', async () => {
      const result = await save({
        maxBytes: 100,
        remainingTotalBytes: 10,
        fetchImage: respondWith(
          'image/png',
          Readable.from([bytesOf(6), bytesOf(5)]),
        ),
      });

      expect(result).toEqual({ ok: false, reason: 'limit_total', host: HOST });
      expect(await filesLeft()).toEqual([]);
    });
  });

  describe('timeout and job cancellation', () => {
    it('drops the image as timeout when no response arrives in time', async () => {
      const result = await save({ timeoutMs: 20, fetchImage: neverResponding });

      expect(result).toEqual({ ok: false, reason: 'timeout', host: HOST });
      expect(await filesLeft()).toEqual([]);
    });

    it('drops the image as timeout when the body stalls, leaving no file', async () => {
      const body = new PassThrough();
      body.write(bytesOf(4));

      const result = await save({
        timeoutMs: 20,
        fetchImage: respondWith('image/png', body),
      });

      expect(result).toEqual({ ok: false, reason: 'timeout', host: HOST });
      expect(body.destroyed).toBe(true);
      expect(await filesLeft()).toEqual([]);
    });

    it('rethrows the job abort before a response arrives', async () => {
      const controller = new AbortController();
      const reason = new Error('job cancelled');

      const saving = save({
        jobSignal: controller.signal,
        fetchImage: neverResponding,
      });
      controller.abort(reason);

      await expect(saving).rejects.toBe(reason);
      expect(await filesLeft()).toEqual([]);
    });

    it('rethrows the job abort while the body is being received, leaving no file', async () => {
      const controller = new AbortController();
      const reason = new Error('job cancelled');
      let reads = 0;
      const body = new Readable({
        read() {
          reads += 1;
          if (reads === 1) {
            this.push(bytesOf(4));
          } else {
            controller.abort(reason);
          }
        },
      });

      const saving = save({
        jobSignal: controller.signal,
        fetchImage: respondWith('image/png', body),
      });

      await expect(saving).rejects.toBe(reason);
      expect(reads).toBeGreaterThanOrEqual(2);
      expect(await filesLeft()).toEqual([]);
    });

    it('rethrows the job abort that lands as the response arrives, leaving no file', async () => {
      const controller = new AbortController();
      const reason = new Error('job cancelled');
      const body = new Readable({ read() {} });

      const saving = save({
        jobSignal: controller.signal,
        fetchImage: () => {
          controller.abort(reason);
          return Promise.resolve({
            ok: true,
            contentType: 'image/png',
            body,
            host: HOST,
          });
        },
      });

      await expect(saving).rejects.toBe(reason);
      expect(body.destroyed).toBe(true);
      expect(await filesLeft()).toEqual([]);
    });

    it('rethrows when the job is already aborted, without fetching', async () => {
      const controller = new AbortController();
      const reason = new Error('job cancelled');
      controller.abort(reason);
      const fetchImage = vi.fn<FetchExternalImage>();

      await expect(
        save({ jobSignal: controller.signal, fetchImage }),
      ).rejects.toBe(reason);
      expect(fetchImage).not.toHaveBeenCalled();
    });
  });

  describe('fetch failures', () => {
    it.each<FetchRejectReason>([
      'not_allowed_url',
      'non_public_address',
      'dns_failed',
      'too_many_redirects',
      'http_status',
      'network_error',
    ])('passes the %s reason through with the failing host', async (reason) => {
      const result = await save({
        fetchImage: async () => ({
          ok: false,
          reason,
          host: 'redirected.example.net',
        }),
      });

      expect(result).toEqual({
        ok: false,
        reason,
        host: 'redirected.example.net',
      });
      expect(await filesLeft()).toEqual([]);
    });

    it('drops the image as network_error when the body fails as soon as the response arrives', async () => {
      // Its 'error' event is emitted on the next tick: the body must already
      // be piped by then, or the error goes uncaught
      const body = new UnobservedErrorRecorder({ read() {} });
      const error = new Error('socket hang up');

      const result = await save({
        fetchImage: () => {
          body.destroy(error);
          return Promise.resolve({
            ok: true,
            contentType: 'image/png',
            body,
            host: HOST,
          });
        },
      });

      expect(result).toEqual({
        ok: false,
        reason: 'network_error',
        host: HOST,
        cause: error,
      });
      expect(await filesLeft()).toEqual([]);
      expect(body.unobservedErrors).toEqual([]);
    });

    it('drops the image as network_error when the body fails midway, leaving no file', async () => {
      const body = new Readable({
        read() {
          this.push(bytesOf(4));
          this.destroy(new Error('socket hang up'));
        },
      });

      const result = await save({ fetchImage: respondWith('image/png', body) });

      expect(result).toMatchObject({
        ok: false,
        reason: 'network_error',
        host: HOST,
        cause: expect.any(Error),
      });
      expect(await filesLeft()).toEqual([]);
    });
  });

  describe('disk failures', () => {
    it('drops the image as network_error with the cause when the assets dir cannot be created', async () => {
      await fs.promises.writeFile(assetsDir, 'not a directory');

      const result = await save({});

      expect(result).toMatchObject({
        ok: false,
        reason: 'network_error',
        host: HOST,
        cause: expect.objectContaining({ code: 'EEXIST' }),
      });
    });

    it('drops the image as network_error with the cause when the file cannot be renamed, leaving no part file', async () => {
      const contentType = 'image/png';
      const fileName = toExternalAssetFileName(IMAGE_URL.href, contentType);
      // A non-empty directory where the file should go makes the rename fail
      const blocker = path.join(assetsDir, fileName ?? '');
      await fs.promises.mkdir(path.join(blocker, 'occupied'), {
        recursive: true,
      });

      const result = await save({
        fetchImage: respondWith(contentType, Readable.from([bytesOf(4)])),
      });

      expect(result).toMatchObject({
        ok: false,
        reason: 'network_error',
        host: HOST,
        cause: expect.any(Error),
      });
      expect(await filesLeft()).toEqual([fileName]);
    });
  });
});

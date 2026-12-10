import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import {
  type AllowedHostEntry,
  type ExternalImageSettings,
  type FetchImageResult,
  type FetchRejectReason,
  fetchImage,
  type LookupAll,
  parseAllowedHostEntry,
} from '../../external-image';
import { createBulkExportMarkdownRenderer } from '../markdown';
import { ASSETS_DIRNAME, toExternalAssetFileName } from './bulk-export-assets';
import {
  createExternalImageEmbedder,
  type FetchExternalImage,
  findExternalImageUrls,
  rewriteExternalImageSrcs,
  type SaveExternalImageOptions,
  saveExternalImage,
} from './embed-external-images';

const { embedderWarn } = vi.hoisted(() => ({ embedderWarn: vi.fn() }));

vi.mock('~/utils/logger', () => ({
  default: (namespace: string) => ({
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn:
      namespace === 'growi:features:page-bulk-export:embed-external-images'
        ? embedderWarn
        : vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('../../external-image', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../external-image')>()),
  fetchImage: vi.fn(),
}));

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

describe('createExternalImageEmbedder', () => {
  const ALLOWED_HOST = 'images.example.com';
  const OTHER_HOST = 'tracker.example.net';
  const urlOf = (name: string, host = ALLOWED_HOST): string =>
    `https://${host}/${name}.png?token=secret-${name}`;
  const imgOf = (url: string): string => `<img src="${url}" alt="">`;

  const lookup: LookupAll = async () => [];
  const isAllowedAddress = (): boolean => true;

  const parseEntry = (text: string): AllowedHostEntry => {
    const result = parseAllowedHostEntry(text);
    if (!result.ok) throw new Error(`invalid entry ${text}`);
    return result.entry;
  };

  const SETTINGS: ExternalImageSettings = {
    allowedHosts: [parseEntry(ALLOWED_HOST)],
    allowPrivateAddresses: false,
    maxBytesPerImage: 1024,
    maxTotalBytesPerJob: 1024 * 1024,
    maxImagesPerJob: 100,
    timeoutMsPerImage: 10_000,
  };

  let outputDir: string;
  let assetsDir: string;
  /** per-URL fetch outcome; every other URL answers a 4-byte PNG */
  let failureByHref: Map<string, FetchImageResult>;
  let bodySizeByHref: Map<string, number>;

  beforeEach(async () => {
    outputDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), 'embed-external-images-embedder-spec-'),
    );
    assetsDir = path.join(outputDir, ASSETS_DIRNAME);
    failureByHref = new Map();
    bodySizeByHref = new Map();
    embedderWarn.mockReset();
    vi.mocked(fetchImage).mockReset();
    vi.mocked(fetchImage).mockImplementation((url) => {
      const failure = failureByHref.get(url.href);
      if (failure != null) return Promise.resolve(failure);
      const size = bodySizeByHref.get(url.href) ?? 4;
      return Promise.resolve({
        ok: true,
        contentType: 'image/png',
        body: Readable.from([Buffer.alloc(size, 0x61)]),
        host: url.hostname,
      });
    });
  });

  afterEach(async () => {
    await fs.promises.rm(outputDir, { recursive: true, force: true });
  });

  const create = (
    overrides: Partial<ExternalImageSettings> = {},
    signal = new AbortController().signal,
  ) =>
    createExternalImageEmbedder({
      outputDir,
      settings: { ...SETTINGS, ...overrides },
      fetchDeps: { lookup, isAllowedAddress },
      signal,
    });

  const pagePath = (name: string): string =>
    path.join(outputDir, 'pages', `${name}.html`);

  const assetNameOf = (url: string): string =>
    toExternalAssetFileName(new URL(url).href, 'image/png') ?? '';

  /** The `src` an embedded image gets in a page at `pagePath('…')`. */
  const embeddedSrcOf = (url: string): string =>
    `../${ASSETS_DIRNAME}/${assetNameOf(url)}`;

  const fetchedHrefs = (): string[] =>
    vi.mocked(fetchImage).mock.calls.map(([url]) => url.href);

  const warnings = (): unknown[] =>
    embedderWarn.mock.calls.map(([fields]) => fields);

  const limitWarnings = (): unknown[] =>
    warnings().filter(
      (fields) =>
        typeof fields === 'object' &&
        fields != null &&
        'reason' in fields &&
        (fields.reason === 'limit_count' || fields.reason === 'limit_total'),
    );

  it('saves allowed images into the assets dir and points src at them', async () => {
    const a = urlOf('a');
    const b = urlOf('b');
    const embedder = await create();

    const html = await embedder.embed(
      `<p>${imgOf(a)}${imgOf(b)}</p>`,
      pagePath('p1'),
    );

    expect(html).toBe(
      `<p>${imgOf(embeddedSrcOf(a))}${imgOf(embeddedSrcOf(b))}</p>`,
    );
    expect((await fs.promises.readdir(assetsDir)).sort()).toEqual(
      [assetNameOf(a), assetNameOf(b)].sort(),
    );
    expect(fetchImage).toHaveBeenCalledWith(
      new URL(a),
      expect.objectContaining({
        allowedHosts: SETTINGS.allowedHosts,
        lookup,
        isAllowedAddress,
      }),
    );
    expect(warnings()).toEqual([]);
  });

  it('never fetches a URL whose host is not allowed, and logs its host only', async () => {
    const allowed = urlOf('a');
    const notAllowed = urlOf('b', OTHER_HOST);
    const embedder = await create();

    const html = await embedder.embed(
      `${imgOf(notAllowed)}${imgOf(allowed)}`,
      pagePath('p1'),
    );

    expect(fetchedHrefs()).toEqual([new URL(allowed).href]);
    expect(html).toBe(`${imgOf(notAllowed)}${imgOf(embeddedSrcOf(allowed))}`);
    expect(warnings()).toEqual([
      expect.objectContaining({ reason: 'not_allowed', host: OTHER_HOST }),
    ]);
    expect(JSON.stringify(embedderWarn.mock.calls)).not.toContain('secret-');
  });

  it('never fetches a URL that is not allowed, on any page', async () => {
    const notAllowed = urlOf('a', OTHER_HOST);
    const embedder = await create();

    const first = await embedder.embed(imgOf(notAllowed), pagePath('p1'));
    const second = await embedder.embed(imgOf(notAllowed), pagePath('p2'));

    expect(fetchedHrefs()).toEqual([]);
    expect(first).toBe(imgOf(notAllowed));
    expect(second).toBe(imgOf(notAllowed));
    expect(warnings()).toEqual([
      expect.objectContaining({ reason: 'not_allowed', host: OTHER_HOST }),
      expect.objectContaining({ reason: 'not_allowed', host: OTHER_HOST }),
    ]);
  });

  it('fetches each URL once per job, across pages', async () => {
    const a = urlOf('a');
    const embedder = await create();

    const first = await embedder.embed(imgOf(a), pagePath('p1'));
    const second = await embedder.embed(
      `${imgOf(a)}${imgOf(a)}`,
      path.join(outputDir, 'pages', 'deeper', 'p2.html'),
    );

    expect(fetchedHrefs()).toEqual([new URL(a).href]);
    expect(first).toBe(imgOf(embeddedSrcOf(a)));
    expect(second).toBe(
      imgOf(`../${embeddedSrcOf(a)}`) + imgOf(`../${embeddedSrcOf(a)}`),
    );
  });

  it('does not retry a URL that failed, and logs it once', async () => {
    const failing = urlOf('failing');
    failureByHref.set(new URL(failing).href, {
      ok: false,
      reason: 'http_status',
      host: ALLOWED_HOST,
    });
    const embedder = await create();

    const first = await embedder.embed(imgOf(failing), pagePath('p1'));
    const second = await embedder.embed(imgOf(failing), pagePath('p2'));

    expect(fetchedHrefs()).toEqual([new URL(failing).href]);
    expect(first).toBe(imgOf(failing));
    expect(second).toBe(imgOf(failing));
    expect(warnings()).toEqual([
      expect.objectContaining({ reason: 'http_status', host: ALLOWED_HOST }),
    ]);
  });

  it('drops only the image that fails, embedding the others on the page', async () => {
    const a = urlOf('a');
    const failing = urlOf('failing');
    const c = urlOf('c');
    failureByHref.set(new URL(failing).href, {
      ok: false,
      reason: 'network_error',
      host: 'redirected.example.org',
    });
    const embedder = await create();

    const html = await embedder.embed(
      `${imgOf(a)}${imgOf(failing)}${imgOf(c)}`,
      pagePath('p1'),
    );

    expect(html).toBe(
      `${imgOf(embeddedSrcOf(a))}${imgOf(failing)}${imgOf(embeddedSrcOf(c))}`,
    );
    expect(warnings()).toEqual([
      expect.objectContaining({
        reason: 'network_error',
        host: 'redirected.example.org',
      }),
    ]);
    expect(JSON.stringify(embedderWarn.mock.calls)).not.toContain('secret-');
  });

  it('logs only the name and code of the error behind a failure, never its message', async () => {
    const a = urlOf('a');
    vi.mocked(fetchImage).mockImplementationOnce((url) =>
      Promise.resolve({
        ok: true,
        contentType: 'image/png',
        body: new Readable({
          read() {
            this.destroy(
              Object.assign(
                new Error(`connection reset while reading ${url}`),
                { code: 'ECONNRESET' },
              ),
            );
          },
        }),
        host: url.hostname,
      }),
    );
    const embedder = await create();

    const html = await embedder.embed(imgOf(a), pagePath('p1'));

    expect(html).toBe(imgOf(a));
    expect(warnings()).toEqual([
      {
        reason: 'network_error',
        host: ALLOWED_HOST,
        cause: { name: 'Error', code: 'ECONNRESET' },
      },
    ]);
  });

  describe('count limit', () => {
    it('stops fetching once the count limit is reached, warning once per job', async () => {
      const urls = ['a', 'b', 'c', 'd'].map((name) => urlOf(name));
      const embedder = await create({ maxImagesPerJob: 2 });

      const first = await embedder.embed(
        urls.slice(0, 3).map(imgOf).join(''),
        pagePath('p1'),
      );
      const second = await embedder.embed(imgOf(urls[3]), pagePath('p2'));

      expect(fetchedHrefs()).toEqual(
        urls.slice(0, 2).map((url) => new URL(url).href),
      );
      expect(first).toBe(
        imgOf(embeddedSrcOf(urls[0])) +
          imgOf(embeddedSrcOf(urls[1])) +
          imgOf(urls[2]),
      );
      expect(second).toBe(imgOf(urls[3]));
      expect(limitWarnings()).toEqual([
        expect.objectContaining({ reason: 'limit_count' }),
      ]);
    });

    it('counts a failed fetch as an attempt', async () => {
      const failing = urlOf('failing');
      const b = urlOf('b');
      failureByHref.set(new URL(failing).href, {
        ok: false,
        reason: 'dns_failed',
        host: ALLOWED_HOST,
      });
      const embedder = await create({ maxImagesPerJob: 1 });

      await embedder.embed(`${imgOf(failing)}${imgOf(b)}`, pagePath('p1'));

      expect(fetchedHrefs()).toEqual([new URL(failing).href]);
    });

    it('does not count a URL that is not allowed', async () => {
      const notAllowed = urlOf('a', OTHER_HOST);
      const b = urlOf('b');
      const embedder = await create({ maxImagesPerJob: 1 });

      const html = await embedder.embed(
        `${imgOf(notAllowed)}${imgOf(b)}`,
        pagePath('p1'),
      );

      expect(html).toBe(`${imgOf(notAllowed)}${imgOf(embeddedSrcOf(b))}`);
    });

    it('still embeds an already-saved URL after the limit is reached', async () => {
      const a = urlOf('a');
      const b = urlOf('b');
      const embedder = await create({ maxImagesPerJob: 1 });

      await embedder.embed(`${imgOf(a)}${imgOf(b)}`, pagePath('p1'));
      const second = await embedder.embed(imgOf(a), pagePath('p2'));

      expect(second).toBe(imgOf(embeddedSrcOf(a)));
    });
  });

  describe('total limit', () => {
    it('stops fetching once an image does not fit in the remaining total, warning once per job', async () => {
      const urls = ['a', 'b', 'c', 'd'].map((name) => urlOf(name));
      for (const url of urls) bodySizeByHref.set(new URL(url).href, 6);
      const embedder = await create({ maxTotalBytesPerJob: 10 });

      const first = await embedder.embed(
        urls.slice(0, 3).map(imgOf).join(''),
        pagePath('p1'),
      );
      const second = await embedder.embed(imgOf(urls[3]), pagePath('p2'));

      // b is fetched but does not fit in the 4 bytes left
      expect(fetchedHrefs()).toEqual(
        urls.slice(0, 2).map((url) => new URL(url).href),
      );
      expect(first).toBe(
        imgOf(embeddedSrcOf(urls[0])) + imgOf(urls[1]) + imgOf(urls[2]),
      );
      expect(second).toBe(imgOf(urls[3]));
      expect(await fs.promises.readdir(assetsDir)).toEqual([
        assetNameOf(urls[0]),
      ]);
      expect(limitWarnings()).toEqual([
        expect.objectContaining({ reason: 'limit_total' }),
      ]);
    });

    it('stops fetching once the saved images fill the total exactly', async () => {
      const urls = ['a', 'b', 'c'].map((name) => urlOf(name));
      for (const url of urls) bodySizeByHref.set(new URL(url).href, 6);
      const embedder = await create({ maxTotalBytesPerJob: 12 });

      await embedder.embed(urls.map(imgOf).join(''), pagePath('p1'));

      expect(fetchedHrefs()).toEqual(
        urls.slice(0, 2).map((url) => new URL(url).href),
      );
      expect(limitWarnings()).toEqual([
        expect.objectContaining({ reason: 'limit_total' }),
      ]);
    });
  });

  describe('resuming a job', () => {
    const ATTACHMENT_ASSET = '0123456789abcdef01234567.png';

    /** Leftovers of an earlier run of the same job. */
    const givenEarlierRun = async (
      files: Readonly<Record<string, number>>,
    ): Promise<void> => {
      await fs.promises.mkdir(assetsDir, { recursive: true });
      await Promise.all(
        Object.entries(files).map(([name, size]) =>
          fs.promises.writeFile(
            path.join(assetsDir, name),
            Buffer.alloc(size, 0x61),
          ),
        ),
      );
    };

    it('reuses images saved earlier and counts them toward the count limit', async () => {
      const saved = urlOf('saved');
      const otherSaved = urlOf('other-saved');
      const b = urlOf('b');
      const c = urlOf('c');
      const partFile = `${toExternalAssetFileName(new URL(b).href, 'image/gif')}.part`;
      await givenEarlierRun({
        [assetNameOf(saved)]: 5,
        [assetNameOf(otherSaved)]: 5,
        [partFile]: 3,
        [ATTACHMENT_ASSET]: 5,
      });
      const embedder = await create({ maxImagesPerJob: 3 });

      const html = await embedder.embed(
        `${imgOf(saved)}${imgOf(b)}${imgOf(c)}`,
        pagePath('p1'),
      );

      expect(fetchedHrefs()).toEqual([new URL(b).href]);
      expect(html).toBe(
        imgOf(embeddedSrcOf(saved)) + imgOf(embeddedSrcOf(b)) + imgOf(c),
      );
      expect(await fs.promises.readdir(assetsDir)).not.toContain(partFile);
      expect(limitWarnings()).toEqual([
        expect.objectContaining({ reason: 'limit_count' }),
      ]);
    });

    it('counts the sizes of images saved earlier, and only those, toward the total limit', async () => {
      const b = urlOf('b');
      const c = urlOf('c');
      bodySizeByHref.set(new URL(c).href, 6);
      await givenEarlierRun({
        [assetNameOf(urlOf('x'))]: 6,
        [assetNameOf(urlOf('y'))]: 6,
        [ATTACHMENT_ASSET]: 100,
      });
      const embedder = await create({ maxTotalBytesPerJob: 20 });

      const html = await embedder.embed(
        `${imgOf(b)}${imgOf(c)}`,
        pagePath('p1'),
      );

      // 8 bytes are left: b (4) fits, c (6) does not
      expect(fetchedHrefs()).toEqual([new URL(b).href, new URL(c).href]);
      expect(html).toBe(`${imgOf(embeddedSrcOf(b))}${imgOf(c)}`);
      expect(limitWarnings()).toEqual([
        expect.objectContaining({ reason: 'limit_total' }),
      ]);
    });

    it('reuses an image saved earlier whatever its extension', async () => {
      const saved = urlOf('saved');
      const svgName =
        toExternalAssetFileName(new URL(saved).href, 'image/svg+xml') ?? '';
      await givenEarlierRun({ [svgName]: 5 });
      const embedder = await create();

      const html = await embedder.embed(imgOf(saved), pagePath('p1'));

      expect(fetchedHrefs()).toEqual([]);
      expect(html).toBe(imgOf(`../${ASSETS_DIRNAME}/${svgName}`));
    });

    it('does not reuse an image saved earlier once its host is no longer allowed', async () => {
      const saved = urlOf('saved', OTHER_HOST);
      await givenEarlierRun({ [assetNameOf(saved)]: 5 });
      const embedder = await create();

      const html = await embedder.embed(imgOf(saved), pagePath('p1'));

      expect(html).toBe(imgOf(saved));
    });
  });

  describe('job cancellation', () => {
    it('rejects with the abort reason when the job is already aborted', async () => {
      const controller = new AbortController();
      const reason = new Error('job cleaned up');
      const embedder = await create({}, controller.signal);
      controller.abort(reason);

      await expect(
        embedder.embed(imgOf(urlOf('a')), pagePath('p1')),
      ).rejects.toBe(reason);
      expect(fetchedHrefs()).toEqual([]);
    });

    it('rejects with the abort reason when the job is aborted during a fetch', async () => {
      const controller = new AbortController();
      const reason = new Error('job cleaned up');
      vi.mocked(fetchImage).mockImplementationOnce((_url, { signal }) => {
        controller.abort(reason);
        return Promise.reject(signal.reason);
      });
      const embedder = await create({}, controller.signal);

      await expect(
        embedder.embed(
          `${imgOf(urlOf('a'))}${imgOf(urlOf('b'))}`,
          pagePath('p1'),
        ),
      ).rejects.toBe(reason);
      expect(fetchedHrefs()).toEqual([new URL(urlOf('a')).href]);
    });
  });
});

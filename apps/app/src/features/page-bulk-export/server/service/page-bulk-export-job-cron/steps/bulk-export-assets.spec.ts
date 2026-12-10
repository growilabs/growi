import {
  ASSETS_DIRNAME,
  IMAGE_EXTENSIONS,
  toExternalAssetFileName,
} from './bulk-export-assets';

describe('toExternalAssetFileName', () => {
  const url = 'https://example.com/images/photo.png';

  it('builds ext-<32 hex chars> plus the extension for each accepted type', () => {
    for (const [contentType, extension] of Object.entries(IMAGE_EXTENSIONS)) {
      const fileName = toExternalAssetFileName(url, contentType);
      expect(fileName).toMatch(
        new RegExp(`^ext-[0-9a-f]{32}${extension.replace('.', '\\.')}$`),
      );
    }
  });

  it('returns the same name for the same URL and different names for different URLs', () => {
    const first = toExternalAssetFileName(url, 'image/png');
    expect(toExternalAssetFileName(url, 'image/png')).toBe(first);
    expect(
      toExternalAssetFileName('https://example.com/other.png', 'image/png'),
    ).not.toBe(first);
  });

  it('does not use the URL text or its extension in the name', () => {
    const fileName = toExternalAssetFileName(
      'https://example.com/evil.html',
      'image/png',
    );
    expect(fileName).toMatch(/^ext-[0-9a-f]{32}\.png$/);
  });

  it.each([
    ['image/svg+xml; charset=utf-8', '.svg'],
    ['image/svg+xml;charset=utf-8', '.svg'],
    ['IMAGE/PNG', '.png'],
    [' image/png ', '.png'],
  ])('accepts the raw header value %j', (contentType, extension) => {
    expect(toExternalAssetFileName(url, contentType)).toBe(
      toExternalAssetFileName(
        url,
        `image/${extension.slice(1) === 'svg' ? 'svg+xml' : 'png'}`,
      ),
    );
    expect(toExternalAssetFileName(url, contentType)).toMatch(
      new RegExp(`^ext-[0-9a-f]{32}\\${extension}$`),
    );
  });

  it.each([
    'text/html; charset=utf-8',
    'constructor; charset=x',
    '__proto__;x=y',
  ])('returns undefined for the unaccepted raw header value %j', (contentType) => {
    expect(toExternalAssetFileName(url, contentType)).toBeUndefined();
  });

  it.each([
    'text/html',
    'application/octet-stream',
    'image/tiff',
    'image/x-icon',
    'image/',
    '',
    'constructor',
    '__proto__',
    'toString',
  ])('returns undefined for the unaccepted type %j', (contentType) => {
    expect(toExternalAssetFileName(url, contentType)).toBeUndefined();
  });

  it.each([
    ['an HTML-looking URL', 'https://example.com/page.html'],
    ['a URL that is a 24-char attachment id', 'a'.repeat(24)],
    ['an empty URL', ''],
    ['a URL with a query and fragment', 'https://example.com/a.html?x=1#y'],
  ])('never ends with .html and never looks like an attachment id for %s', (_label, input) => {
    for (const contentType of Object.keys(IMAGE_EXTENSIONS)) {
      const fileName = toExternalAssetFileName(input, contentType);
      expect(fileName).toBeDefined();
      expect(fileName?.endsWith('.html')).toBe(false);
      // an attachment asset is named `<24-char id>` + optional extension
      expect(fileName).not.toMatch(/^[0-9a-z]{24}(\.|$)/);
    }
  });
});

describe('shared asset constants', () => {
  it('keeps the assets directory name and accepted types', () => {
    expect(ASSETS_DIRNAME).toBe('_bulk-export-assets');
    expect(IMAGE_EXTENSIONS).toEqual({
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/gif': '.gif',
      'image/webp': '.webp',
      'image/avif': '.avif',
      'image/bmp': '.bmp',
      'image/svg+xml': '.svg',
    });
  });
});

import { createHash } from 'node:crypto';

/**
 * Directory (relative to a job's html output dir) that downloaded images are
 * written into, once per job. pdf-converter scans the job dir recursively for
 * `*.html`, so the directory name does not keep assets out of that scan — the
 * extensions chosen for the asset file names do.
 */
export const ASSETS_DIRNAME = '_bulk-export-assets';

/**
 * File extensions for image content types whose rendering in pdf-converter's
 * Chromium depends on the extension (SVG renders only as `.svg`). Other
 * `image/*` types are saved without an extension by attachment embedding:
 * Chromium sniffs raster images from their bytes.
 */
export const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg',
};

/** Attachment assets are named by their 24-char id and never start with this. */
export const EXTERNAL_ASSET_PREFIX = 'ext-';

/**
 * `ext-<hash>`, the part of an external asset's name that depends on the URL
 * only (the extension comes from the response).
 */
export const toExternalAssetStem = (url: string): string =>
  `${EXTERNAL_ASSET_PREFIX}${createHash('sha256').update(url).digest('hex').slice(0, 32)}`;

/**
 * Name of the local copy of an external image, or `undefined` when its content
 * type is not in `IMAGE_EXTENSIONS`. The name never contains URL text or
 * response header values, so it can neither end in `.html` (pdf-converter would
 * convert it as a page) nor collide with a 24-char attachment id name.
 */
export function toExternalAssetFileName(
  url: string,
  contentType: string,
): string | undefined {
  // `contentType` is the raw response header: drop parameters, ignore case
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  // hasOwn: keys such as "constructor" must not resolve to inherited members
  if (!Object.hasOwn(IMAGE_EXTENSIONS, mediaType)) {
    return undefined;
  }
  return `${toExternalAssetStem(url)}${IMAGE_EXTENSIONS[mediaType]}`;
}

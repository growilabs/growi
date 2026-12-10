import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { FetchImageResult, FetchRejectReason } from '../../external-image';
import { toExternalAssetFileName } from './bulk-export-assets';
import { toRelativeHref } from './to-relative-href';

/**
 * Every tag in the bulk-export renderer's output, reading each `"…"` as one
 * unit: attribute values are always double-quoted and keep `<` / `>` literally,
 * while text never contains a literal `<` (see research.md, the finding on
 * `<img>` in sanitized HTML). Consuming every tag, not only `<img`, keeps a
 * match from starting inside another element's attribute value, such as a link
 * title `"<img "`. Group 1 is set for `<img>` tags.
 */
const TAG = /<(img\b)?(?:"[^"]*"|[^">])*>/g;

/**
 * Inside one tag: the `src` value (groups 1 and 2), or any other quoted value,
 * which is skipped whole so that ` src="` inside e.g. `alt` is never taken.
 */
const SRC_OR_QUOTED_VALUE = /(\ssrc=")([^"]*)"|"[^"]*"/g;

const CHARACTER_REFERENCE =
  /&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|(amp|quot|lt|gt|apos));/g;

const NAMED_CHARACTERS: Readonly<Record<string, string>> = {
  amp: '&',
  quot: '"',
  lt: '<',
  gt: '>',
  apos: "'",
};

const MAX_CODE_POINT = 0x10ffff;

function decodeCharacterReferences(value: string): string {
  return value.replace(
    CHARACTER_REFERENCE,
    (reference, hex?: string, decimal?: string, name?: string) => {
      if (name != null) {
        return NAMED_CHARACTERS[name] ?? reference;
      }
      const codePoint =
        hex != null
          ? Number.parseInt(hex, 16)
          : Number.parseInt(decimal ?? '', 10);
      // Out-of-range references are left as written: fromCodePoint would throw
      return codePoint <= MAX_CODE_POINT
        ? String.fromCodePoint(codePoint)
        : reference;
    },
  );
}

type ExternalImageSrc = {
  /** offsets of the raw `src` value within the tag */
  readonly start: number;
  readonly end: number;
  readonly url: URL;
};

/** The `src` of an `<img>` tag, when it is an `http:` / `https:` URL. */
function findExternalImageSrc(imgTag: string): ExternalImageSrc | undefined {
  for (const match of imgTag.matchAll(SRC_OR_QUOTED_VALUE)) {
    const [, prefix, rawValue] = match;
    if (prefix == null || rawValue == null) {
      continue;
    }
    const url = URL.parse(decodeCharacterReferences(rawValue));
    if (
      url == null ||
      (url.protocol !== 'http:' && url.protocol !== 'https:')
    ) {
      return undefined;
    }
    const start = match.index + prefix.length;
    return { start, end: start + rawValue.length, url };
  }
  return undefined;
}

/**
 * External image URLs referenced by `<img src>` in `html`, each once, in order
 * of first appearance. Two URLs are the same when their `URL#href` is.
 */
export function findExternalImageUrls(html: string): URL[] {
  const urlByHref = new Map<string, URL>();
  for (const [tag, img] of html.matchAll(TAG)) {
    if (img == null) {
      continue;
    }
    const url = findExternalImageSrc(tag)?.url;
    if (url != null && !urlByHref.has(url.href)) {
      urlByHref.set(url.href, url);
    }
  }
  return [...urlByHref.values()];
}

/**
 * Point the `src` of each `<img>` whose URL is in `assetPathByHref` at the
 * local copy, relative to `fileOutputPath`. Every other byte is kept as is.
 *
 * @param assetPathByHref - absolute asset file path, keyed by the `URL#href`
 *   of a URL `findExternalImageUrls` returned
 * @param fileOutputPath - absolute path the HTML will be written to
 */
export function rewriteExternalImageSrcs(
  html: string,
  assetPathByHref: ReadonlyMap<string, string>,
  fileOutputPath: string,
): string {
  if (assetPathByHref.size === 0) {
    return html;
  }
  return html.replace(TAG, (tag, img?: string) => {
    if (img == null) {
      return tag;
    }
    const src = findExternalImageSrc(tag);
    const assetPath =
      src != null ? assetPathByHref.get(src.url.href) : undefined;
    if (src == null || assetPath == null) {
      return tag;
    }
    // toRelativeHref percent-encodes every segment, so the value never
    // contains `"` or `&` and needs no attribute escaping
    const newValue = toRelativeHref(fileOutputPath, assetPath);
    return `${tag.slice(0, src.start)}${newValue}${tag.slice(src.end)}`;
  });
}

export type SkipReason =
  | 'not_allowed'
  | 'limit_count'
  | 'limit_total'
  | 'too_large'
  | 'timeout'
  | 'unsupported_type'
  | FetchRejectReason;

/** `fetchImage` with everything but the URL and the signal bound by the caller. */
export type FetchExternalImage = (
  url: URL,
  signal: AbortSignal,
) => Promise<FetchImageResult>;

export type SaveExternalImageOptions = {
  readonly assetsDir: string;
  readonly maxBytes: number;
  /** what is left of the job's total size limit */
  readonly remainingTotalBytes: number;
  readonly timeoutMs: number;
  /** aborts when the export job is cleaned up */
  readonly jobSignal: AbortSignal;
  readonly fetchImage: FetchExternalImage;
};

export type SaveExternalImageResult =
  | { readonly ok: true; readonly filePath: string; readonly bytes: number }
  | {
      readonly ok: false;
      readonly reason: SkipReason;
      readonly host: string;
      /** the error behind a `network_error` this function caught, for the log */
      readonly cause?: unknown;
    };

class SizeLimitExceededError extends Error {}

/** Passes chunks through until more than `limit` bytes have gone by. */
function createByteLimiter(limit: number): {
  readonly stream: Transform;
  readonly bytes: () => number;
} {
  let received = 0;
  const stream = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > limit) {
        callback(new SizeLimitExceededError());
        return;
      }
      callback(null, chunk);
    },
  });
  return { stream, bytes: () => received };
}

/**
 * Fetch `url` and save it in `assetsDir` under `toExternalAssetFileName`,
 * streaming the body to disk. Any failure drops this image only, except a job
 * abort, which rejects with `jobSignal.reason`. Nothing but the finished file
 * is left behind.
 */
export async function saveExternalImage(
  url: URL,
  {
    assetsDir,
    maxBytes,
    remainingTotalBytes,
    timeoutMs,
    jobSignal,
    fetchImage,
  }: SaveExternalImageOptions,
): Promise<SaveExternalImageResult> {
  jobSignal.throwIfAborted();
  const signal = AbortSignal.any([jobSignal, AbortSignal.timeout(timeoutMs)]);
  const skipped = (
    reason: SkipReason,
    host: string,
  ): SaveExternalImageResult => ({ ok: false, reason, host });
  /** The result for a caught `err`, once a job abort has been ruled out. */
  const failed = (err: unknown, host: string): SaveExternalImageResult => {
    if (signal.aborted) return skipped('timeout', host);
    if (err instanceof SizeLimitExceededError) {
      // When the remaining total is the tighter bound, the image may well fit
      // the per-image limit: the total is what ran out
      return skipped(
        maxBytes <= remainingTotalBytes ? 'too_large' : 'limit_total',
        host,
      );
    }
    // SkipReason has no value for a disk error, which also lands here: the
    // cause tells them apart
    return { ok: false, reason: 'network_error', host, cause: err };
  };

  let fetched: FetchImageResult;
  try {
    // Before the fetch: no await may come between the body's arrival and the
    // pipeline, or an error the body emits meanwhile has no listener
    await fs.promises.mkdir(assetsDir, { recursive: true });
    signal.throwIfAborted();
    fetched = await fetchImage(url, signal);
  } catch (err) {
    if (jobSignal.aborted) throw jobSignal.reason;
    return failed(err, url.hostname);
  }
  if (!fetched.ok) {
    return skipped(fetched.reason, fetched.host);
  }

  const { body, host } = fetched;
  const fileName = toExternalAssetFileName(url.href, fetched.contentType);
  if (fileName == null) {
    body.destroy();
    return skipped('unsupported_type', host);
  }

  const filePath = path.join(assetsDir, fileName);
  const partPath = `${filePath}.part`;
  const limiter = createByteLimiter(Math.min(maxBytes, remainingTotalBytes));
  try {
    await pipeline(body, limiter.stream, fs.createWriteStream(partPath), {
      signal,
    });
    await fs.promises.rename(partPath, filePath);
  } catch (err) {
    body.destroy();
    // A failed cleanup must not replace the outcome: only a job abort rejects
    await fs.promises.rm(partPath, { force: true }).catch(() => {});
    if (jobSignal.aborted) throw jobSignal.reason;
    return failed(err, host);
  }
  return { ok: true, filePath, bytes: limiter.bytes() };
}

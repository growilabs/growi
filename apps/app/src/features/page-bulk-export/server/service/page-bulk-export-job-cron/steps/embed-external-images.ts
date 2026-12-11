import fs from 'node:fs';
import path from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import loggerFactory from '~/utils/logger';

import {
  type AddressPolicy,
  type ExternalImageSettings,
  type FetchImageResult,
  type FetchRejectReason,
  fetchImage,
  isHostAllowed,
  type LookupAll,
} from '../../external-image';
import {
  ASSETS_DIRNAME,
  EXTERNAL_ASSET_PREFIX,
  toExternalAssetFileName,
  toExternalAssetStem,
} from './bulk-export-assets';
import { toRelativeHref } from './to-relative-href';

const logger = loggerFactory(
  'growi:features:page-bulk-export:embed-external-images',
);

/**
 * Every tag, reading each `"…"` as one unit (see research.md, I12).
 * Group 1 is set for `<img>` tags.
 */
const TAG = /<(img\b)?(?:"[^"]*"|[^">])*>/g;

/**
 * Inside one tag: the `src` value (groups 1 and 2), or any other quoted value,
 * skipped whole (I12).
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

/** The result for an error caught while saving, once a job abort is ruled out. */
const classifySaveError = (
  err: unknown,
  host: string,
  {
    timedOut,
    maxBytes,
    remainingTotalBytes,
  }: {
    readonly timedOut: boolean;
    readonly maxBytes: number;
    readonly remainingTotalBytes: number;
  },
): SaveExternalImageResult => {
  if (timedOut) return { ok: false, reason: 'timeout', host };
  if (err instanceof SizeLimitExceededError) {
    // When the remaining total is the tighter bound, the image may well fit
    // the per-image limit: the total is what ran out
    const reason =
      maxBytes <= remainingTotalBytes ? 'too_large' : 'limit_total';
    return { ok: false, reason, host };
  }
  // SkipReason has no value for a disk error, which also lands here: the
  // cause tells them apart
  return { ok: false, reason: 'network_error', host, cause: err };
};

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
  let host = url.hostname;
  let body: Readable | undefined;
  let partPath: string | undefined;
  try {
    // Before the fetch: no await may come between the body's arrival and the
    // pipeline, or an error the body emits meanwhile has no listener
    await fs.promises.mkdir(assetsDir, { recursive: true });
    signal.throwIfAborted();
    const fetched = await fetchImage(url, signal);
    host = fetched.host;
    if (!fetched.ok) {
      return { ok: false, reason: fetched.reason, host };
    }
    body = fetched.body;

    const fileName = toExternalAssetFileName(url.href, fetched.contentType);
    if (fileName == null) {
      body.destroy();
      return { ok: false, reason: 'unsupported_type', host };
    }
    const filePath = path.join(assetsDir, fileName);
    partPath = `${filePath}.part`;
    const limiter = createByteLimiter(Math.min(maxBytes, remainingTotalBytes));
    await pipeline(body, limiter.stream, fs.createWriteStream(partPath), {
      signal,
    });
    await fs.promises.rename(partPath, filePath);
    return { ok: true, filePath, bytes: limiter.bytes() };
  } catch (err) {
    body?.destroy();
    // A failed cleanup must not replace the outcome: only a job abort rejects
    if (partPath != null) {
      await fs.promises.rm(partPath, { force: true }).catch(() => {});
    }
    if (jobSignal.aborted) throw jobSignal.reason;
    return classifySaveError(err, host, {
      timedOut: signal.aborted,
      maxBytes,
      remainingTotalBytes,
    });
  }
}

export type ExternalImageEmbedder = {
  /** Returns `htmlString` with fetched images' `src` rewritten to relative asset paths. */
  embed(htmlString: string, fileOutputPath: string): Promise<string>;
};

type SavedAssets = {
  readonly pathByStem: Map<string, string>;
  readonly totalBytes: number;
};

/**
 * External assets an earlier run of the same job left in `assetsDir`, so that
 * a resumed job neither fetches them again nor starts its limits from zero.
 * Unfinished `.part` files are deleted.
 */
async function collectSavedAssets(assetsDir: string): Promise<SavedAssets> {
  const pathByStem = new Map<string, string>();
  let totalBytes = 0;
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(assetsDir, { withFileTypes: true });
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') {
      return { pathByStem, totalBytes };
    }
    throw err;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(EXTERNAL_ASSET_PREFIX)) {
      continue;
    }
    const filePath = path.join(assetsDir, entry.name);
    if (entry.name.endsWith('.part')) {
      // biome-ignore lint/performance/noAwaitInLoops: a handful of leftovers at most
      await fs.promises.rm(filePath, { force: true });
      continue;
    }
    const { size } = await fs.promises.stat(filePath);
    totalBytes += size;
    pathByStem.set(path.parse(entry.name).name, filePath);
  }
  return { pathByStem, totalBytes };
}

/**
 * The parts of a caught error that are safe to log: messages are left out,
 * since an error raised under the HTTP stack may quote the request URL.
 */
const describeCause = (cause: unknown): Record<string, unknown> | undefined =>
  cause instanceof Error
    ? { name: cause.name, code: 'code' in cause ? cause.code : undefined }
    : undefined;

/**
 * Embedder for one run of one export job: no URL is fetched twice, and the
 * limits hold across pages.
 */
export async function createExternalImageEmbedder({
  outputDir,
  settings,
  fetchDeps,
  signal,
}: {
  readonly outputDir: string;
  readonly settings: ExternalImageSettings;
  readonly fetchDeps: {
    readonly lookup: LookupAll;
    readonly isAllowedAddress: AddressPolicy;
  };
  readonly signal: AbortSignal;
}): Promise<ExternalImageEmbedder> {
  const assetsDir = path.join(outputDir, ASSETS_DIRNAME);
  const { pathByStem, totalBytes: savedTotalBytes } =
    await collectSavedAssets(assetsDir);
  const failedHrefs = new Set<string>();
  let attempts = pathByStem.size;
  let totalBytes = savedTotalBytes;
  let limitReached = false;

  const fetchExternalImage: FetchExternalImage = (url, fetchSignal) =>
    fetchImage(url, {
      allowedHosts: settings.allowedHosts,
      lookup: fetchDeps.lookup,
      isAllowedAddress: fetchDeps.isAllowedAddress,
      signal: fetchSignal,
    });

  const warnSkipped = (
    reason: SkipReason,
    host: string,
    cause?: unknown,
  ): void => {
    logger.warn(
      { reason, host, cause: describeCause(cause) },
      'Skipped an external image for bulk export',
    );
  };

  /** Stops all later fetches in this job, so it warns once. */
  const reachLimit = (
    reason: 'limit_count' | 'limit_total',
    host: string,
  ): void => {
    limitReached = true;
    logger.warn(
      { reason, host },
      'Stopped fetching external images for this bulk export job: a job limit was reached',
    );
  };

  const resolve = async (url: URL): Promise<string | undefined> => {
    // Never recorded, so that what is recorded stays bounded by the job limits
    if (!isHostAllowed(url.hostname, settings.allowedHosts)) {
      warnSkipped('not_allowed', url.hostname);
      return undefined;
    }
    if (failedHrefs.has(url.href)) {
      return undefined;
    }
    const stem = toExternalAssetStem(url.href);
    const savedPath = pathByStem.get(stem);
    if (savedPath != null) {
      return savedPath;
    }
    // Limits stop fetching only: what is already saved is still embedded
    if (limitReached) {
      return undefined;
    }
    if (attempts >= settings.maxImagesPerJob) {
      reachLimit('limit_count', url.hostname);
      return undefined;
    }
    const remainingTotalBytes = settings.maxTotalBytesPerJob - totalBytes;
    if (remainingTotalBytes <= 0) {
      reachLimit('limit_total', url.hostname);
      return undefined;
    }

    attempts += 1;
    const result = await saveExternalImage(url, {
      assetsDir,
      maxBytes: settings.maxBytesPerImage,
      remainingTotalBytes,
      timeoutMs: settings.timeoutMsPerImage,
      jobSignal: signal,
      fetchImage: fetchExternalImage,
    });
    if (!result.ok) {
      if (result.reason === 'limit_total') {
        reachLimit(result.reason, result.host);
      } else {
        warnSkipped(result.reason, result.host, result.cause);
      }
      failedHrefs.add(url.href);
      return undefined;
    }
    totalBytes += result.bytes;
    pathByStem.set(stem, result.filePath);
    return result.filePath;
  };

  return {
    async embed(htmlString, fileOutputPath) {
      const assetPathByHref = new Map<string, string>();
      // One image at a time, so that memory and connections stay flat
      for (const url of findExternalImageUrls(htmlString)) {
        signal.throwIfAborted();
        // biome-ignore lint/performance/noAwaitInLoops: fetches are deliberately sequential (see above)
        const assetPath = await resolve(url);
        if (assetPath != null) {
          assetPathByHref.set(url.href, assetPath);
        }
      }
      return rewriteExternalImageSrcs(
        htmlString,
        assetPathByHref,
        fileOutputPath,
      );
    },
  };
}

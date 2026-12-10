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

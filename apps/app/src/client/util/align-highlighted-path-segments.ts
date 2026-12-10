import { DevidedPagePath } from '@growi/core/dist/models';
import { normalizePath } from '@growi/core/dist/utils/path-utils';

// The `/` of a closing tag is the only `/` in a highlighted path that is not a
// path separator.
const SEPARATOR_OUTSIDE_TAG_PATTERN = /(?<!<)\//;
const MARK_OPEN_TAG_PATTERN = /<em\b[^>]*>/y;
const MARK_CLOSE_TAG = '</em>';
const CHARACTER_REFERENCE_PATTERN = /&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/iy;

const NAMED_CHARACTER_REFERENCES: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);

const toSegments = (path: string, separator: string | RegExp): string[] =>
  path.split(separator).filter((segment) => segment.length > 0);

/** A highlighted range of a plain segment, with the tag that opened it. */
interface Mark {
  readonly openTag: string;
  readonly start: number;
  readonly end: number;
}

/** How far a reading of the markup has got: `markupIndex` chars of the markup account for `textIndex` chars of the text. */
interface Reading {
  readonly markupIndex: number;
  readonly textIndex: number;
  readonly marks: readonly Mark[];
  readonly openMark?: Pick<Mark, 'openTag' | 'start'>;
}

const matchAt = (
  pattern: RegExp,
  markup: string,
  index: number,
): RegExpExecArray | null => {
  pattern.lastIndex = index;
  return pattern.exec(markup);
};

const decodeCharacterReference = ([, decimal, hex, name]: RegExpExecArray):
  | string
  | undefined => {
  if (name != null) {
    return NAMED_CHARACTER_REFERENCES[name.toLowerCase()];
  }
  const codePoint =
    decimal != null ? Number.parseInt(decimal, 10) : Number.parseInt(hex, 16);
  return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : undefined;
};

/** The character reference at `index` decoded, with its length in the markup. */
const readCharacterReference = (
  markup: string,
  index: number,
): { readonly decoded: string; readonly length: number } | undefined => {
  const reference = matchAt(CHARACTER_REFERENCE_PATTERN, markup, index);
  const decoded =
    reference != null ? decodeCharacterReference(reference) : undefined;
  return reference != null && decoded != null
    ? { decoded, length: reference[0].length }
    : undefined;
};

// Every way the markup at `markupIndex` can be read against the text. The
// sanitized markup alone is ambiguous -- `&lt;` is an escaped "<" or a literal
// "&lt;" the sanitizer left as is, `<em>` is a highlight or part of the page
// name -- so the plain text decides, and all readings are offered.
const nextReadings = (
  markup: string,
  text: string,
  { markupIndex, textIndex, marks, openMark }: Reading,
): Reading[] => {
  const readings: Reading[] = [];

  if (textIndex < text.length && markup[markupIndex] === text[textIndex]) {
    readings.push({
      markupIndex: markupIndex + 1,
      textIndex: textIndex + 1,
      marks,
      openMark,
    });
  }

  const reference = readCharacterReference(markup, markupIndex);
  if (reference != null && text.startsWith(reference.decoded, textIndex)) {
    readings.push({
      markupIndex: markupIndex + reference.length,
      textIndex: textIndex + reference.decoded.length,
      marks,
      openMark,
    });
  }

  if (openMark == null) {
    const openTag = matchAt(MARK_OPEN_TAG_PATTERN, markup, markupIndex)?.[0];
    if (openTag != null) {
      readings.push({
        markupIndex: markupIndex + openTag.length,
        textIndex,
        marks,
        openMark: { openTag, start: textIndex },
      });
    }
  } else if (markup.startsWith(MARK_CLOSE_TAG, markupIndex)) {
    readings.push({
      markupIndex: markupIndex + MARK_CLOSE_TAG.length,
      textIndex,
      marks: [...marks, { ...openMark, end: textIndex }],
    });
  }

  return readings;
};

/**
 * The highlighted ranges of `text` according to `markup`, or `undefined` when
 * the markup is not `text` with highlight tags around parts of it.
 */
const findMarks = (
  markup: string,
  text: string,
): readonly Mark[] | undefined => {
  const pending: Reading[] = [{ markupIndex: 0, textIndex: 0, marks: [] }];
  // A reading that reached the same position before failed from there, whatever its marks
  const visited = new Set<string>();

  for (let reading = pending.pop(); reading != null; reading = pending.pop()) {
    const { markupIndex, textIndex, openMark } = reading;
    if (
      markupIndex === markup.length &&
      textIndex === text.length &&
      openMark == null
    ) {
      return reading.marks;
    }

    const key = `${markupIndex}:${textIndex}:${openMark != null}`;
    if (!visited.has(key)) {
      visited.add(key);
      // Reversed so that the first reading is tried first
      pending.push(...nextReadings(markup, text, reading).reverse());
    }
  }
  return undefined;
};

// Built from the plain text, so what is shown never depends on how the server
// escaped it; only the highlight's own opening tag is taken from the markup.
const toHighlightedHtml = (text: string, marks: readonly Mark[]): string => {
  let html = '';
  let cursor = 0;
  for (const { openTag, start, end } of marks) {
    html += `${escapeHtml(text.slice(cursor, start))}${openTag}${escapeHtml(text.slice(start, end))}${MARK_CLOSE_TAG}`;
    cursor = end;
  }
  return `${html}${escapeHtml(text.slice(cursor))}`;
};

/**
 * Pair every segment of `path` (root-first) with HTML that shows exactly that
 * segment's text, highlighted as in `highlightedPath`. An entry is `undefined`
 * when that segment's markup cannot be read as its text -- callers render it
 * as plain text.
 *
 * Segments are split on `/` outside tags and each pairing is verified by
 * text, so an `<em>` never shifts the correspondence (unlike re-running
 * `DevidedPagePath` on the markup, whose regexes can match the `/` of `</em>`).
 */
export const alignHighlightedPathSegments = (
  path: string,
  highlightedPath?: string | null,
): readonly (string | undefined)[] => {
  const plainSegments = toSegments(normalizePath(path), '/');
  const highlightedSegments = highlightedPath
    ? toSegments(highlightedPath, SEPARATOR_OUTSIDE_TAG_PATTERN)
    : [];
  if (plainSegments.length !== highlightedSegments.length) {
    return plainSegments.map(() => undefined);
  }

  return plainSegments.map((plainSegment, index) => {
    const marks = findMarks(highlightedSegments[index], plainSegment);
    return marks != null ? toHighlightedHtml(plainSegment, marks) : undefined;
  });
};

/**
 * The page name of `path` with trailing-date bundling (`evalDatePath`) applied.
 *
 * - With `highlightedPath`: an HTML string for the caller to inject — each
 *   segment's highlight when it is reliably resolved, otherwise that segment
 *   HTML-escaped.
 * - Without it: the plain page name as text, for the caller to render as text.
 */
export const buildHighlightedPageName = (
  path: string,
  highlightedPath?: string | null,
): string => {
  const devided = new DevidedPagePath(path, false, true);
  if (devided.isRoot || highlightedPath == null) {
    return devided.latter;
  }

  const plainSegments = toSegments(devided.latter, '/');
  const pageNameSegments = alignHighlightedPathSegments(
    path,
    highlightedPath,
  ).slice(-plainSegments.length);

  return pageNameSegments
    .map((segment, index) => segment ?? escapeHtml(plainSegments[index]))
    .join('/');
};

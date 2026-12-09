import { isTopPage } from '@growi/core/dist/utils/page-path-utils';
import { normalizePath } from '@growi/core/dist/utils/path-utils';

import { collectAncestorPaths } from '~/server/util/collect-ancestor-paths';

// Text parts of user-role messages only
export type UserText = readonly string[];

// Delimiters are fixed by design.md (isSpecifiedPage / isSpecifiedPlacement rules)
const OPENING_DELIMITERS: ReadonlySet<string> = new Set([
  '@',
  '(',
  '（',
  '「',
  '『',
  '"',
  "'",
]);
const CLOSING_DELIMITERS: ReadonlySet<string> = new Set([
  ')',
  '）',
  '」',
  '』',
  '"',
  "'",
  '、',
  '。',
  '！',
  '？',
  '：',
]);
// Only a boundary when followed by end of text or whitespace, so `/a.md` does not specify `/a`
const ASCII_SENTENCE_PUNCTUATION: ReadonlySet<string> = new Set([
  '.',
  ',',
  ':',
  '!',
  '?',
]);

const isWhitespace = (char: string): boolean => /\s/u.test(char);

const isOpeningBoundary = (char: string | undefined): boolean =>
  char == null || isWhitespace(char) || OPENING_DELIMITERS.has(char);

const isEndOrWhitespace = (char: string | undefined): boolean =>
  char == null || isWhitespace(char);

const isClosingBoundary = (message: string, index: number): boolean => {
  const char = message[index];
  if (isEndOrWhitespace(char) || CLOSING_DELIMITERS.has(char)) {
    return true;
  }
  return (
    ASCII_SENTENCE_PUNCTUATION.has(char) &&
    isEndOrWhitespace(message[index + 1])
  );
};

const appearsDelimitedIn = (candidate: string, message: string): boolean => {
  for (
    let index = message.indexOf(candidate);
    index !== -1;
    index = message.indexOf(candidate, index + 1)
  ) {
    let end = index + candidate.length;
    // A trailing slash on the mentioned path does not change the page
    if (message[end] === '/' && candidate !== '/') {
      end += 1;
    }
    if (
      isOpeningBoundary(message[index - 1]) &&
      isClosingBoundary(message, end)
    ) {
      return true;
    }
  }
  return false;
};

const appearsDelimited = (candidate: string, text: UserText): boolean =>
  text.some((message) => appearsDelimitedIn(candidate, message));

export const isSpecifiedPage = (
  page: { readonly id: string; readonly path: string },
  text: UserText,
): boolean =>
  appearsDelimited(normalizePath(page.path), text) ||
  appearsDelimited(`/${page.id}`, text);

// The path itself, or under a specified non-root path
export const isSpecifiedPlacement = (path: string, text: UserText): boolean => {
  const normalized = normalizePath(path);
  const ancestors = collectAncestorPaths(normalized).filter(
    (ancestor) => !isTopPage(ancestor),
  );
  return [normalized, ...ancestors].some((candidate) =>
    appearsDelimited(candidate, text),
  );
};

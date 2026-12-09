import type { Lang } from '@growi/core';
import { isTopPage } from '@growi/core/dist/utils/page-path-utils';
import { normalizePath } from '@growi/core/dist/utils/path-utils';

import { collectAncestorPaths } from '~/server/util/collect-ancestor-paths';

// Text parts of user-role messages only
export type UserText = readonly string[];

// The only words that specify the top page; a bare `/` never does (see design.md's delimiter rules
// for what is left out and research.md's top-page Decision for why).
export const TOP_PAGE_PHRASES: { readonly [L in Lang]: readonly string[] } = {
  en_US: ['top page', 'root page'],
  ja_JP: ['トップページ', 'ルートページ'],
  zh_CN: ['根页面'],
  fr_FR: ['page racine'],
  ko_KR: ['톱 페이지', '탑 페이지', '루트 페이지'],
};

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
    if (message[end] === '/') {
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

const isKatakana = (char: string | undefined): boolean =>
  char != null && /\p{Script=Katakana}/u.test(char);
const isHiragana = (char: string | undefined): boolean =>
  char != null && /\p{Script=Hiragana}/u.test(char);

// A Japanese particle (hiragana) may follow a katakana phrase directly; for Han and Hangul
// the end of a word cannot be told apart from a longer word, so only the path delimiters count.
const phraseEndsAt = (phrase: string, message: string, end: number): boolean =>
  isClosingBoundary(message, end) ||
  (isKatakana(phrase.at(-1)) && isHiragana(message[end]));

const phraseAppearsDelimitedIn = (phrase: string, message: string): boolean =>
  Array.from(
    // Evaluated in-process only, so RegExp.escape is safe here
    message.matchAll(new RegExp(RegExp.escape(phrase), 'giu')),
  ).some(
    (match) =>
      isOpeningBoundary(message[match.index - 1]) &&
      phraseEndsAt(phrase, message, match.index + match[0].length),
  );

const ALL_TOP_PAGE_PHRASES: readonly string[] =
  Object.values(TOP_PAGE_PHRASES).flat();

// User text carries no locale, so the phrases of every locale are looked for
const isTopPageNamed = (text: UserText): boolean =>
  text.some((message) =>
    ALL_TOP_PAGE_PHRASES.some((phrase) =>
      phraseAppearsDelimitedIn(phrase, message),
    ),
  );

export const isSpecifiedPage = (
  page: { readonly id: string; readonly path: string },
  text: UserText,
): boolean => {
  const path = normalizePath(page.path);
  const isPathSpecified = isTopPage(path)
    ? isTopPageNamed(text)
    : appearsDelimited(path, text);
  return isPathSpecified || appearsDelimited(`/${page.id}`, text);
};

// The path itself, or under a specified non-root path
export const isSpecifiedPlacement = (path: string, text: UserText): boolean => {
  const normalized = normalizePath(path);
  if (isTopPage(normalized)) {
    return isTopPageNamed(text);
  }
  const ancestors = collectAncestorPaths(normalized).filter(
    (ancestor) => !isTopPage(ancestor),
  );
  return [normalized, ...ancestors].some((candidate) =>
    appearsDelimited(candidate, text),
  );
};

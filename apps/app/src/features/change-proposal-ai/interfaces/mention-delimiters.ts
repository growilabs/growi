// The characters that delimit a page mention in user text, besides whitespace and the
// ends of the text (design.md's delimiter rules for isSpecifiedPage / isSpecifiedPlacement).
// The server matches mentions with them; the client avoids them in the paths it writes.
export const MENTION_OPENING_DELIMITERS: ReadonlySet<string> = new Set([
  '@',
  '(',
  '（',
  '「',
  '『',
  '"',
  "'",
]);
export const MENTION_CLOSING_DELIMITERS: ReadonlySet<string> = new Set([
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
// Only a delimiter when followed by end of text or whitespace, so `/a.md` does not specify `/a`
export const MENTION_ASCII_SENTENCE_PUNCTUATION: ReadonlySet<string> = new Set([
  '.',
  ',',
  ':',
  '!',
  '?',
]);

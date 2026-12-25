/**
 * Decides whether a translated value has to be checked by a person. When in
 * doubt the answer is yes: a false positive only costs a review.
 */

const REVIEW_PATTERNS: readonly RegExp[] = [
  // Tags, including unclosed or malformed ones
  /[<>]/,
  // Character references, with or without the closing ';'
  /&[#a-z]/i,
  // Addresses: with a scheme, protocol-relative, "www.", or a path as the whole value
  /[a-z][a-z0-9+.-]*:[/\\]{2}/i,
  /(^|[\s"'(=])[/\\]{2}\S/,
  /^\s*[/\\]/,
  /\bwww\./i,
  /(javascript|vbscript):/i,
  /\b(https?|ftp|data|mailto|tel|file|blob):\S/i,
  // i18next syntax that pulls in other content or skips escaping
  /\$t\(/,
  /\{\{\s*-/,
];

const matchesAnyPattern = (text: string): boolean =>
  REVIEW_PATTERNS.some((pattern) => pattern.test(text));

export const requiresMarkupReview = (value: unknown): boolean => {
  // Locale values are strings; anything else is unexpected.
  if (typeof value !== 'string') {
    return true;
  }
  // Browsers ignore tabs and line breaks inside an address, so the value is
  // also checked with control characters removed.
  return (
    matchesAnyPattern(value) || matchesAnyPattern(value.replace(/\p{Cc}/gu, ''))
  );
};

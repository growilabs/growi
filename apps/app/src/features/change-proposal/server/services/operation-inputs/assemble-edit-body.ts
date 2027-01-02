import type { StringEdit } from '../../../interfaces';
import { type StringEditFailure, splitAtMatches } from './split-at-matches';

export type AssembleRejection =
  | {
      readonly code: 'edit-failed';
      readonly failure: StringEditFailure & { readonly editIndex: number };
    }
  | { readonly code: 'body-too-large' };

export type AssembleEditBodyResult =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false; readonly rejection: AssembleRejection };

// CRLF and lone CR -> LF
export const normalizeLineEndings = (text: string): string =>
  text.replace(/\r\n?/g, '\n');

const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');

export const assembleEditBody = (
  baseBody: string,
  edits: readonly StringEdit[],
  maxBytes: number,
): AssembleEditBodyResult => {
  let body = normalizeLineEndings(baseBody);
  for (const [editIndex, { replaceAll, ...edit }] of edits.entries()) {
    const oldString = normalizeLineEndings(edit.oldString);
    const newString = normalizeLineEndings(edit.newString);

    const split = splitAtMatches(body, { oldString, replaceAll });
    if (!split.ok) {
      return {
        ok: false,
        rejection: {
          code: 'edit-failed',
          failure: { ...split.failure, editIndex },
        },
      };
    }

    // Checked before joining: a few chained replaceAll edits can ask for gigabytes.
    // Any other edit adds no more than its own newString.
    if (replaceAll === true) {
      const matchCount = split.pieces.length - 1;
      const growth = matchCount * (bytesOf(newString) - bytesOf(oldString));
      if (growth > 0 && bytesOf(body) + growth > maxBytes) {
        return { ok: false, rejection: { code: 'body-too-large' } };
      }
    }

    body = split.pieces.join(newString);
  }
  return { ok: true, body };
};

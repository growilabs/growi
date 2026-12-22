import type { StringEdit } from '../../../interfaces';
import { applyStringEdit, type StringEditFailure } from './apply-string-edit';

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

// Computed without building the result: a few chained replaceAll edits can ask for gigabytes.
// Only replaceAll needs it; any other edit adds no more than its own newString.
const exceedsAfterReplaceAll = (
  body: string,
  { oldString, newString, replaceAll }: StringEdit,
  maxBytes: number,
): boolean => {
  if (replaceAll !== true || oldString === '') return false;
  const matchCount = body.split(oldString).length - 1;
  const growth = matchCount * (bytesOf(newString) - bytesOf(oldString));
  return growth > 0 && bytesOf(body) + growth > maxBytes;
};

export const assembleEditBody = (
  baseBody: string,
  edits: readonly StringEdit[],
  maxBytes: number,
): AssembleEditBodyResult => {
  let body = normalizeLineEndings(baseBody);
  for (const [editIndex, edit] of edits.entries()) {
    const normalizedEdit = {
      ...edit,
      oldString: normalizeLineEndings(edit.oldString),
      newString: normalizeLineEndings(edit.newString),
    };
    if (exceedsAfterReplaceAll(body, normalizedEdit, maxBytes)) {
      return { ok: false, rejection: { code: 'body-too-large' } };
    }
    const applied = applyStringEdit(body, normalizedEdit);
    if (!applied.ok) {
      return {
        ok: false,
        rejection: {
          code: 'edit-failed',
          failure: { ...applied.failure, editIndex },
        },
      };
    }
    body = applied.body;
  }
  return { ok: true, body };
};

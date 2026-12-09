import type { StringEdit, StringEditsFailure } from '@growi/core/dist/utils';

export const SHRINK_REJECT_RATIO = 0.5;
export const SHRINK_CHECK_MIN_BASE_CHARS = 400;

export type AssembleRejection =
  | { readonly code: 'edit-failed'; readonly failure: StringEditsFailure }
  | {
      readonly code: 'shrinks-too-much';
      readonly baseChars: number;
      readonly resultChars: number;
    }
  | { readonly code: 'empty-result' };

export type AssembleEditBodyResult =
  | {
      readonly ok: true;
      readonly body: string;
      readonly normalizedBase: string;
    }
  | { readonly ok: false; readonly rejection: AssembleRejection };

// CRLF and lone CR -> LF
export const normalizeLineEndings = (text: string): string => {
  throw new Error('not implemented: normalizeLineEndings');
};

export const assembleEditBody = (
  baseBody: string,
  edits: readonly StringEdit[],
): AssembleEditBodyResult => {
  throw new Error('not implemented: assembleEditBody');
};

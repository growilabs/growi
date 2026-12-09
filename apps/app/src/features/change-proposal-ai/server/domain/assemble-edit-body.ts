import type { StringEdit, StringEditsFailure } from '@growi/core/dist/utils';
import { applyStringEdits } from '@growi/core/dist/utils';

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
export const normalizeLineEndings = (text: string): string =>
  text.replace(/\r\n?/g, '\n');

export const assembleEditBody = (
  baseBody: string,
  edits: readonly StringEdit[],
): AssembleEditBodyResult => {
  const normalizedBase = normalizeLineEndings(baseBody);
  const normalizedEdits = edits.map((edit) => ({
    ...edit,
    oldString: normalizeLineEndings(edit.oldString),
    newString: normalizeLineEndings(edit.newString),
  }));

  const applied = applyStringEdits(normalizedBase, normalizedEdits);
  if (!applied.ok) {
    return {
      ok: false,
      rejection: { code: 'edit-failed', failure: applied.failure },
    };
  }

  const { body } = applied;
  if (body.length === 0) {
    return { ok: false, rejection: { code: 'empty-result' } };
  }

  const baseChars = normalizedBase.length;
  if (
    baseChars >= SHRINK_CHECK_MIN_BASE_CHARS &&
    body.length < baseChars * SHRINK_REJECT_RATIO
  ) {
    return {
      ok: false,
      rejection: {
        code: 'shrinks-too-much',
        baseChars,
        resultChars: body.length,
      },
    };
  }

  return { ok: true, body, normalizedBase };
};

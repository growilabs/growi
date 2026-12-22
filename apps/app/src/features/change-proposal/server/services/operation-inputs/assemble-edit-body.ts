import type { StringEdit, StringEditsFailure } from '@growi/core/dist/utils';
import { applyStringEdits } from '@growi/core/dist/utils';

export type AssembleRejection = {
  readonly code: 'edit-failed';
  readonly failure: StringEditsFailure;
};

export type AssembleEditBodyResult =
  | { readonly ok: true; readonly body: string }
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

  return { ok: true, body: applied.body };
};

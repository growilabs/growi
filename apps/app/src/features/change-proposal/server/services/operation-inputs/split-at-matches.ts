import type { StringEdit } from '../../../interfaces';

export type EditOccurrence = {
  readonly line: number;
  readonly column: number;
  readonly context: string;
};

export type StringEditFailure =
  | { readonly kind: 'empty-old-string' }
  | { readonly kind: 'not-found' }
  | {
      readonly kind: 'ambiguous';
      readonly matchCount: number;
      readonly occurrences: readonly EditOccurrence[];
    };

export type SplitResult =
  | { readonly ok: true; readonly pieces: readonly string[] }
  | { readonly ok: false; readonly failure: StringEditFailure };

const MAX_OCCURRENCES = 3;
const MAX_CONTEXT_CHARS = 120;

const toOccurrence = (body: string, index: number): EditOccurrence => {
  const before = body.slice(0, index);
  const line = before.split('\n').length;
  const column = index - (before.lastIndexOf('\n') + 1) + 1;
  // Center the window on the match, clamped to the body
  const start = Math.max(0, index - MAX_CONTEXT_CHARS / 2);
  return {
    line,
    column,
    context: body.slice(start, start + MAX_CONTEXT_CHARS),
  };
};

/**
 * Splits the body at the places a literal replacement applies to; joining the pieces with
 * newString gives the result. The caller can size the result from the pieces before building it.
 * Strings are compared as-is; normalizing line endings is the caller's job.
 * Failures are returned, never thrown.
 */
export const splitAtMatches = (
  body: string,
  { oldString, replaceAll }: Pick<StringEdit, 'oldString' | 'replaceAll'>,
): SplitResult => {
  if (oldString === '') {
    return { ok: false, failure: { kind: 'empty-old-string' } };
  }

  const pieces = body.split(oldString);
  const matchCount = pieces.length - 1;
  if (matchCount === 0) {
    return { ok: false, failure: { kind: 'not-found' } };
  }
  if (matchCount > 1 && replaceAll !== true) {
    const occurrences: EditOccurrence[] = [];
    let index = 0;
    for (const piece of pieces.slice(
      0,
      Math.min(matchCount, MAX_OCCURRENCES),
    )) {
      index += piece.length;
      occurrences.push(toOccurrence(body, index));
      index += oldString.length;
    }
    return {
      ok: false,
      failure: { kind: 'ambiguous', matchCount, occurrences },
    };
  }

  return { ok: true, pieces };
};

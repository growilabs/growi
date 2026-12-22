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

export type StringEditResult =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false; readonly failure: StringEditFailure };

const MAX_OCCURRENCES = 3;
const MAX_CONTEXT_CHARS = 120;

const findAllIndexes = (body: string, needle: string): number[] => {
  const indexes: number[] = [];
  let from = 0;
  for (;;) {
    const index = body.indexOf(needle, from);
    if (index === -1) return indexes;
    indexes.push(index);
    from = index + needle.length;
  }
};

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
 * Applies one literal replacement.
 * Strings are compared as-is; normalizing line endings is the caller's job.
 * Failures are returned, never thrown.
 */
export const applyStringEdit = (
  body: string,
  { oldString, newString, replaceAll }: StringEdit,
): StringEditResult => {
  if (oldString === '') {
    return { ok: false, failure: { kind: 'empty-old-string' } };
  }

  const indexes = findAllIndexes(body, oldString);
  if (indexes.length === 0) {
    return { ok: false, failure: { kind: 'not-found' } };
  }
  if (indexes.length > 1 && replaceAll !== true) {
    return {
      ok: false,
      failure: {
        kind: 'ambiguous',
        matchCount: indexes.length,
        occurrences: indexes
          .slice(0, MAX_OCCURRENCES)
          .map((index) => toOccurrence(body, index)),
      },
    };
  }

  // split/join keeps newString literal ('$&' etc. are not special)
  return { ok: true, body: body.split(oldString).join(newString) };
};

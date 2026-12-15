export type StringEdit = {
  readonly oldString: string;
  readonly newString: string;
  readonly replaceAll?: boolean;
};

export type EditOccurrence = {
  readonly line: number;
  readonly column: number;
  readonly context: string;
};

export type StringEditsFailure =
  | { readonly kind: 'empty-old-string'; readonly editIndex: number }
  | { readonly kind: 'not-found'; readonly editIndex: number }
  | {
      readonly kind: 'ambiguous';
      readonly editIndex: number;
      readonly matchCount: number;
      readonly occurrences: readonly EditOccurrence[];
    };

export type StringEditsResult =
  | {
      readonly ok: true;
      readonly body: string;
      // number of replacements made by each edit, in order
      readonly replacements: readonly number[];
    }
  | { readonly ok: false; readonly failure: StringEditsFailure };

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
 * Applies literal replacements in order, each against the result of the previous one.
 * Strings are compared as-is; normalizing line endings is the caller's job.
 * Failures are returned, never thrown.
 */
export const applyStringEdits = (
  body: string,
  edits: readonly StringEdit[],
): StringEditsResult => {
  let current = body;
  const replacements: number[] = [];

  for (const [editIndex, edit] of edits.entries()) {
    if (edit.oldString === '') {
      return { ok: false, failure: { kind: 'empty-old-string', editIndex } };
    }

    const indexes = findAllIndexes(current, edit.oldString);
    if (indexes.length === 0) {
      return { ok: false, failure: { kind: 'not-found', editIndex } };
    }
    if (indexes.length > 1 && edit.replaceAll !== true) {
      return {
        ok: false,
        failure: {
          kind: 'ambiguous',
          editIndex,
          matchCount: indexes.length,
          occurrences: indexes
            .slice(0, MAX_OCCURRENCES)
            .map((index) => toOccurrence(current, index)),
        },
      };
    }

    // split/join keeps newString literal ('$&' etc. are not special)
    current = current.split(edit.oldString).join(edit.newString);
    replacements.push(indexes.length);
  }

  return { ok: true, body: current, replacements };
};

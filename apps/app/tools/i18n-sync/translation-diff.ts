/**
 * Compares and combines the JSON of one locale file before and after a
 * POEditor export. Pure functions, no I/O.
 */

/** Leaf key paths (e.g. "a.b.c") that differ between the two sides. */
export interface TranslationDiff {
  readonly addedKeys: readonly string[];
  readonly removedKeys: readonly string[];
  readonly changedKeys: readonly string[];
}

/**
 * Flattens a nested locale object into a map of leaf key path (e.g.
 * "a.b.c") -> leaf value. Only plain objects are descended into; any other
 * value (string, number, array, etc.) is treated as a leaf, matching how
 * i18next locale JSON files are structured (nested namespaces of strings).
 */
const flattenToLeafPaths = (
  obj: Readonly<Record<string, unknown>>,
  prefix = '',
): Map<string, unknown> => {
  const result = new Map<string, unknown>();

  for (const [key, value] of Object.entries(obj)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;

    if (isPlainObject(value)) {
      for (const [nestedPath, nestedValue] of flattenToLeafPaths(value, path)) {
        result.set(nestedPath, nestedValue);
      }
      continue;
    }

    result.set(path, value);
  }

  return result;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
};

export const diffTranslations = (
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): TranslationDiff => {
  const beforeLeaves = flattenToLeafPaths(before);
  const afterLeaves = flattenToLeafPaths(after);

  return {
    addedKeys: [...afterLeaves.keys()].filter((key) => !beforeLeaves.has(key)),
    removedKeys: [...beforeLeaves.keys()].filter(
      (key) => !afterLeaves.has(key),
    ),
    changedKeys: [...afterLeaves.keys()].filter(
      (key) =>
        beforeLeaves.has(key) && beforeLeaves.get(key) !== afterLeaves.get(key),
    ),
  };
};

/**
 * The content to write: `after`, except that a `''` leaf, which means "not yet
 * translated in POEditor", keeps the value of `before` or is left out (see
 * research.md's fallback-language Decision). A new nested object with nothing
 * translated is left out too.
 *
 * Keys stay in the order of `before`, with new ones last, because POEditor
 * orders keys differently and a reviewer reads the line diff.
 */
export const mergeTranslations = (
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!(key in after)) {
      continue;
    }

    const afterValue = after[key];
    if (isPlainObject(afterValue)) {
      const beforeValue = before[key];
      const mergedNested = mergeTranslations(
        isPlainObject(beforeValue) ? beforeValue : {},
        afterValue,
      );
      if (!(key in before) && Object.keys(mergedNested).length === 0) {
        continue;
      }
      result[key] = mergedNested;
      continue;
    }

    if (afterValue === '') {
      if (key in before) {
        result[key] = before[key];
      }
      continue;
    }

    result[key] = afterValue;
  }

  return result;
};

/**
 * Returns `after` with any leaf that exists in `before` but is missing from
 * `after` added back (using `before`'s own value), whenever that leaf still
 * exists in `sourceLanguageContent` (en_US, the source language).
 *
 * `mergeTranslations` cannot itself tell "this key was deleted" apart from
 * "POEditor's export for this language just hasn't caught up with a key en_US
 * still declares" -- both look identical as "missing from `after`". Feeding it
 * this function's output instead of the raw export means a lagging export never
 * turns into a proposed deletion of a key the source language still has.
 *
 * A leaf missing from both `after` and `sourceLanguageContent` is left
 * missing: the key is gone from the source language too, so removing it is
 * right.
 */
export const restoreKeysStillInSource = (
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  sourceLanguageContent: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const afterLeaves = flattenToLeafPaths(after);
  const sourceLeaves = flattenToLeafPaths(sourceLanguageContent);

  const walk = (
    beforeObj: Readonly<Record<string, unknown>>,
    afterObj: Readonly<Record<string, unknown>>,
    prefix: string,
  ): Record<string, unknown> => {
    const result: Record<string, unknown> = { ...afterObj };

    for (const [key, beforeValue] of Object.entries(beforeObj)) {
      const path = prefix === '' ? key : `${prefix}.${key}`;

      if (isPlainObject(beforeValue)) {
        const afterNested = isPlainObject(afterObj[key])
          ? (afterObj[key] as Record<string, unknown>)
          : {};
        const merged = walk(beforeValue, afterNested, path);
        if (Object.keys(merged).length > 0) {
          result[key] = merged;
        }
        continue;
      }

      if (afterLeaves.has(path) || !sourceLeaves.has(path)) {
        continue;
      }

      result[key] = beforeValue;
    }

    return result;
  };

  return walk(before, after, '');
};

/**
 * Keeps only the leaves of `candidate` whose full path also exists as a
 * leaf in `reference`, recursively -- e.g. filtering a non-source
 * language's file down to the key set `en_US` actually declares (see
 * research.md's `sync_terms`-addition Decision).
 */
export const filterToKnownKeys = (
  reference: Readonly<Record<string, unknown>>,
  candidate: Readonly<Record<string, unknown>>,
): Record<string, unknown> => {
  const referenceLeaves = flattenToLeafPaths(reference);

  const walk = (
    obj: Readonly<Record<string, unknown>>,
    prefix: string,
  ): Record<string, unknown> => {
    const result: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(obj)) {
      const path = prefix === '' ? key : `${prefix}.${key}`;

      if (isPlainObject(value)) {
        const nested = walk(value, path);
        if (Object.keys(nested).length > 0) {
          result[key] = nested;
        }
        continue;
      }

      if (referenceLeaves.has(path)) {
        result[key] = value;
      }
    }

    return result;
  };

  return walk(candidate, '');
};

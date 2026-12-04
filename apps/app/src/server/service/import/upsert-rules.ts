import type { BulkOperationBase, UnorderedBulkOperation } from 'mongodb';

type ImportedDocument = Record<string, unknown>;

/**
 * How an archive document is written in upsert mode, keyed on `matchKeys`
 * (the fields that identify "the same document" in the destination).
 */
export type UpsertRule =
  /** Replace the matched document with the archive document. */
  | { readonly onMatch: 'replace'; readonly matchKeys: readonly string[] }
  /**
   * Keep the matched document's `_id`, and take the archive's other fields only when
   * its `timestampField` is newer. An unmatched archive document is inserted as-is.
   */
  | {
      readonly onMatch: 'keepNewer';
      readonly matchKeys: readonly string[];
      readonly timestampField: string;
    };

const DEFAULT_UPSERT_RULE: UpsertRule = {
  onMatch: 'replace',
  matchKeys: ['_id'],
};

/** Collections whose upsert does not match on `_id` alone. */
export const UPSERT_RULES: Readonly<Record<string, UpsertRule>> = {
  pages: { onMatch: 'replace', matchKeys: ['path'] },
  searchhistories: {
    onMatch: 'keepNewer',
    matchKeys: ['user', 'keyword'],
    timestampField: 'lastSearchedAt',
  },
};

export const resolveUpsertRule = (
  rules: Readonly<Record<string, UpsertRule>>,
  collectionName: string,
): UpsertRule => rules[collectionName] ?? DEFAULT_UPSERT_RULE;

const pickMatchFilter = (
  document: ImportedDocument,
  matchKeys: readonly string[],
): ImportedDocument =>
  Object.fromEntries(matchKeys.map((key) => [key, document[key]]));

/**
 * An update pipeline: on insert the archive values (with its `_id`) are taken; on a
 * match `_id` stays and the other fields change only when the archive is newer.
 * Archive values are wrapped in `$literal` so a string starting with `$` is never
 * read as a field path.
 */
const buildKeepNewerPipeline = (
  document: ImportedDocument,
  matchKeys: readonly string[],
  timestampField: string,
): ImportedDocument[] => {
  const isArchiveNewer = {
    $lt: [`$${timestampField}`, { $literal: document[timestampField] }],
  };
  const updatedFields = Object.entries(document)
    .filter(([key]) => key !== '_id' && !matchKeys.includes(key))
    .map(([key, value]) => [
      key,
      { $cond: [isArchiveNewer, { $literal: value }, `$${key}`] },
    ]);

  return [
    {
      $set: {
        _id: { $ifNull: ['$_id', { $literal: document._id }] },
        ...Object.fromEntries(updatedFields),
      },
    },
  ];
};

export const addUpsertOperation = (
  bulk: UnorderedBulkOperation,
  rule: UpsertRule,
  document: ImportedDocument,
): BulkOperationBase => {
  const operation = bulk
    .find(pickMatchFilter(document, rule.matchKeys))
    .upsert();

  switch (rule.onMatch) {
    case 'replace':
      return operation.replaceOne(document);
    case 'keepNewer':
      return operation.updateOne(
        buildKeepNewerPipeline(document, rule.matchKeys, rule.timestampField),
      );
  }
};

import type { VaultReader } from '@growi/core/dist/interfaces/vault';

// Lowercase on purpose: ids are compared as strings against namespaces built
// from ObjectId.toString(), which is always lowercase.
const OBJECT_ID_RE = /^[0-9a-f]{24}$/;

export type ParsedVaultReader =
  | { readonly ok: true; readonly reader: VaultReader }
  | { readonly ok: false; readonly reason: string };

/** Accept a reader only when the user id and every group id have the ObjectId shape. */
export const parseVaultReader = (raw: unknown): ParsedVaultReader => {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, reason: 'reader must be an object' };
  }
  const { userId, groupIds } = raw as Record<string, unknown>;
  if (typeof userId !== 'string' || !OBJECT_ID_RE.test(userId)) {
    return { ok: false, reason: 'reader.userId must be a 24-hex ObjectId' };
  }
  if (
    !Array.isArray(groupIds) ||
    !groupIds.every((g) => typeof g === 'string' && OBJECT_ID_RE.test(g))
  ) {
    return {
      ok: false,
      reason: 'reader.groupIds must be an array of 24-hex ObjectIds',
    };
  }
  return { ok: true, reader: { userId, groupIds: groupIds as string[] } };
};

/**
 * Namespaces a reader may read: public, restricted-link, one per group,
 * and the reader's own only-me namespace.
 * Throws on a malformed reader, because ids become part of ref names.
 */
export const readableNamespaces = (reader: VaultReader): readonly string[] => {
  const parsed = parseVaultReader(reader);
  if (!parsed.ok) {
    throw new RangeError(parsed.reason);
  }
  const { userId, groupIds } = parsed.reader;
  return [
    'public',
    'restricted-link',
    ...[...new Set(groupIds)].map((gid) => `group-${gid}`),
    `user-${userId}-only-me`,
  ];
};

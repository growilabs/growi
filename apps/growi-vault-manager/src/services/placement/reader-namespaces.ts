import type { VaultReader } from '@growi/core/dist/interfaces/vault';
import { objectIdUtils } from '@growi/core/dist/utils';

import {
  groupNamespace,
  onlyMeNamespace,
  PUBLIC_NAMESPACE,
  RESTRICTED_LINK_NAMESPACE,
} from './namespace-names.js';

export type ParsedVaultReader =
  | { readonly ok: true; readonly reader: VaultReader }
  | { readonly ok: false; readonly reason: string };

/**
 * Accept a reader only when the user id and every group id have the ObjectId shape.
 * isValidObjectId accepts lowercase 24-hex only: ids are compared as strings against
 * namespaces built from ObjectId.toString(), which is always lowercase.
 */
export const parseVaultReader = (raw: unknown): ParsedVaultReader => {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, reason: 'reader must be an object' };
  }
  const { userId, groupIds } = raw as Record<string, unknown>;
  if (typeof userId !== 'string' || !objectIdUtils.isValidObjectId(userId)) {
    return { ok: false, reason: 'reader.userId must be a 24-hex ObjectId' };
  }
  if (
    !Array.isArray(groupIds) ||
    !groupIds.every(
      (g) => typeof g === 'string' && objectIdUtils.isValidObjectId(g),
    )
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
    PUBLIC_NAMESPACE,
    RESTRICTED_LINK_NAMESPACE,
    ...[...new Set(groupIds)].map(groupNamespace),
    onlyMeNamespace(userId),
  ];
};

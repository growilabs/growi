/**
 * Decodes git's raw tree object format ("<mode> <name>\0<20-byte oid>"
 * repeated) into entries shaped and ordered like isomorphic-git's readTree, so
 * that switching the tree reader does not change what callers see.
 */

export interface RawTreeEntry {
  readonly mode: string;
  readonly path: string;
  readonly oid: string;
  readonly type: 'blob' | 'tree' | 'commit';
}

const OID_BYTES = 20;

// Same table as isomorphic-git's mode2type.
const TYPE_BY_MODE: Readonly<Record<string, RawTreeEntry['type']>> = {
  '040000': 'tree',
  '100644': 'blob',
  '100755': 'blob',
  '120000': 'blob',
  '160000': 'commit',
};

export class UnsafeTreeEntryNameError extends Error {
  constructor(name: string) {
    super(`Unsafe tree entry name: ${JSON.stringify(name)}`);
    this.name = 'UnsafeTreeEntryNameError';
  }
}

/**
 * The checks isomorphic-git (1.38.8, GitTree parseBuffer) applies when it
 * reads a tree, which mirror git's verify_path(): separators, "." and "..",
 * and ".git" including its NTFS / HFS+ aliases.
 */
export function isUnsafeName(name: string): boolean {
  const hfsClean = name.replace(
    /[\u200C-\u200F\u202A-\u202E\u206A-\u206F\uFEFF]/g,
    '',
  );
  const ntfsClean = hfsClean.split(':')[0];
  const normalized = ntfsClean.toLowerCase().replace(/[. ]+$/, '');
  return (
    name.includes('\\') ||
    name.includes('/') ||
    hfsClean === '.' ||
    hfsClean === '..' ||
    normalized === '.git' ||
    /^\.?git~[1-9]$/.test(normalized)
  );
}

/**
 * @throws when the content is not a well-formed tree, has a mode git does not
 *   write, or names an entry unsafely.
 */
export function parseTreeObject(content: Buffer): RawTreeEntry[] {
  const entries: RawTreeEntry[] = [];
  let cursor = 0;
  while (cursor < content.length) {
    const space = content.indexOf(0x20, cursor);
    const nul = space === -1 ? -1 : content.indexOf(0, space);
    if (nul === -1 || nul + 1 + OID_BYTES > content.length) {
      throw new Error(`Malformed tree object at byte ${cursor}`);
    }

    let mode = content.toString('latin1', cursor, space);
    if (mode === '40000') mode = '040000';
    const type = TYPE_BY_MODE[mode];
    if (type == null) {
      throw new Error(`Unexpected tree entry mode: ${mode}`);
    }

    const name = content.toString('utf8', space + 1, nul);
    if (isUnsafeName(name)) {
      throw new UnsafeTreeEntryNameError(name);
    }

    const oid = content.toString('hex', nul + 1, nul + 1 + OID_BYTES);
    entries.push({ mode, path: name, oid, type });
    cursor = nul + 1 + OID_BYTES;
  }
  // isomorphic-git's GitTree sorts by plain string comparison, not git's order.
  return entries.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
}

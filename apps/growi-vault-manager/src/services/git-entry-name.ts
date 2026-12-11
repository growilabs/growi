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

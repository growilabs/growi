import {
  getParentPath,
  normalizePath,
} from '@growi/core/dist/utils/path-utils';

type PageCreateTarget =
  | { readonly path: string; readonly parentPath: string }
  // Without `path`, the server generates an untitled page under `parentPath`
  | { readonly parentPath: string };

const toPageTarget = (targetPath: string): PageCreateTarget => ({
  path: targetPath,
  parentPath: getParentPath(targetPath),
});

/**
 * Interpret the "Create under" input of PageCreateModal.
 * - An empty input or '/' designates the root to create an untitled page under.
 * - An input ending with '/' designates a parent to create an untitled page under when that page exists,
 *   and the page to create otherwise.
 * - Any other input designates the page to create.
 */
export const resolvePageCreateTarget = async (
  input: string,
  isExistingPage: (path: string) => Promise<boolean>,
): Promise<PageCreateTarget> => {
  const trimmed = input.trim();
  const targetPath = normalizePath(trimmed);

  if (targetPath === '/') {
    return { parentPath: '/' };
  }

  if (!trimmed.endsWith('/')) {
    return toPageTarget(targetPath);
  }

  return (await isExistingPage(targetPath))
    ? { parentPath: targetPath }
    : toPageTarget(targetPath);
};

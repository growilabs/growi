import {
  getParentPath,
  normalizePath,
} from '@growi/core/dist/utils/path-utils';

type PageCreateTarget =
  | { readonly path: string; readonly parentPath: string }
  // Without `path`, the server generates an untitled page under `parentPath`
  | { readonly parentPath: string };

/**
 * Interpret the "Create under" input of PageCreateModal.
 * The root, or an existing page written with a trailing '/', designates the parent of an untitled page;
 * any other input designates the page to create.
 */
export const resolvePageCreateTarget = async (
  input: string,
  isExistingPage: (path: string) => Promise<boolean>,
): Promise<PageCreateTarget> => {
  const trimmed = input.trim();
  const targetPath = normalizePath(trimmed);

  const isParentDesignated =
    targetPath === '/' ||
    (trimmed.endsWith('/') && (await isExistingPage(targetPath)));

  return isParentDesignated
    ? { parentPath: targetPath }
    : { path: targetPath, parentPath: getParentPath(targetPath) };
};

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
 * An empty input or one ending with '/' designates the parent of an untitled page;
 * any other input designates the page to create.
 */
export const resolvePageCreateTarget = (input: string): PageCreateTarget => {
  const trimmed = input.trim();
  const targetPath = normalizePath(trimmed);

  return trimmed === '' || trimmed.endsWith('/')
    ? { parentPath: targetPath }
    : { path: targetPath, parentPath: getParentPath(targetPath) };
};

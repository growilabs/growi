import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Whether the converter may fetch `url` while rendering a job whose files live
 * under `allowedRoot`: only that job's own files and inline data: URIs.
 *
 * `allowedRoot` is compared as written, so pass the same directory path the
 * job's HTML file paths were built from (see bulk-export-pdf-rendering
 * design.md, Security Considerations).
 */
export function isAllowedRequest(url: string, allowedRoot: string): boolean {
  if (url.startsWith('data:')) return true;
  if (!url.startsWith('file:')) return false;

  let target: string;
  try {
    target = fileURLToPath(url);
  } catch {
    // e.g. a file URL with a host, or with an encoded path separator
    return false;
  }

  const relative = path.relative(allowedRoot, target);
  const isOutside =
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative);
  return relative !== '' && !isOutside;
}

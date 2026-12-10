import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Whether the converter may fetch `url` while rendering a job whose files live
 * under `allowedRoot`.
 *
 * Page HTML is authored by wiki users, so anything it references is untrusted:
 * only this job's own files and inline data: URIs are fetched.
 *
 * `allowedRoot` is compared as written, without resolving symlinks, because the
 * browser requests the path as written too. Pass the same directory path the
 * job's HTML file paths were built from.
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
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  );
}

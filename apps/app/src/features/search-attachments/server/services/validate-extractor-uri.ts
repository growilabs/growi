import { isIP } from 'node:net';

import { isCloudMetadataAddress } from '~/server/util/cloud-metadata-address';

// Re-exported so existing importers keep using this module's name.
export { isCloudMetadataAddress };

const BLOCKED_METADATA_HOSTNAMES = new Set(['metadata.google.internal']);

export type ExtractorUriValidationResult =
  | { ok: true }
  | { ok: false; reason: 'invalid_url' | 'invalid_scheme' | 'metadata_ip' };

/** `URL#hostname` keeps the brackets of an IPv6 literal (`[::1]`). */
export const stripIpv6Brackets = (hostname: string): string =>
  hostname.replace(/^\[(.*)\]$/, '$1');

const isBlockedHost = (hostname: string): boolean => {
  const host = stripIpv6Brackets(hostname);
  if (isIP(host) !== 0) return isCloudMetadataAddress(host);
  return BLOCKED_METADATA_HOSTNAMES.has(host.toLowerCase().replace(/\.$/, ''));
};

/**
 * Validates an extractor URI for safe use.
 *
 * Rejects:
 * - Non-http(s) schemes (prevents file://, ftp://, data:, javascript:, etc.)
 * - Cloud metadata addresses and host names (prevents SSRF targeting
 *   instance metadata APIs)
 * - Unparseable URIs
 *
 * Accepts:
 * - http and https schemes
 * - Any hostname including k8s DNS (.cluster.local, .svc), docker-compose service names
 * - Loopback addresses (127.x.x.x, ::1, localhost)
 * - RFC1918 private ranges (10.x.x.x, 172.16-31.x.x, 192.168.x.x)
 * - Public hostnames
 *
 * Host names are not resolved, so a name that resolves to a metadata address
 * is not caught here. This is a pure function with no side effects.
 */
export const validateExtractorUri = (
  uri: string,
): ExtractorUriValidationResult => {
  let parsed: URL;

  try {
    parsed = new URL(uri);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }

  // Only allow http and https schemes
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'invalid_scheme' };
  }

  if (isBlockedHost(parsed.hostname)) {
    return { ok: false, reason: 'metadata_ip' };
  }

  return { ok: true };
};

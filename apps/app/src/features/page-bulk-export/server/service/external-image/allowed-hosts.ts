import { isIP, isIPv4, isIPv6 } from 'node:net';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';
import { domainToASCII } from 'node:url';

export type AllowedHostEntry =
  | { readonly kind: 'host'; readonly host: string }
  | { readonly kind: 'wildcard'; readonly pattern: string }
  | { readonly kind: 'ip'; readonly address: string };

export type ParseAllowedHostEntryResult =
  | { readonly ok: true; readonly entry: AllowedHostEntry }
  | { readonly ok: false };

const REJECTED: ParseAllowedHostEntryResult = { ok: false };

const WILDCARD_PREFIX = '*.';

// domainToASCII() silently drops everything from a path/query/fragment
// delimiter on, percent-decodes, and maps full-width forms to ASCII, so these
// are checked on the raw (NFKC-normalized) text before it runs.
const FORBIDDEN_CHARS = /[\s/\\:@?#%[\]*]/;

const LDH_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_HOSTNAME_LENGTH = 253;

const toAsciiHostname = (text: string): string | undefined => {
  if (FORBIDDEN_CHARS.test(text.normalize('NFKC'))) return undefined;

  const ascii = domainToASCII(text);
  // A non-canonical IP spelling ("127.1", "0x7f.0.0.1") comes back as an IP;
  // Node refuses to match such a host as a DNS name.
  if (ascii === '' || isIP(ascii) !== 0) return undefined;

  const hostname = ascii.endsWith('.') ? ascii.slice(0, -1) : ascii;
  if (hostname.length > MAX_HOSTNAME_LENGTH) return undefined;
  if (!hostname.split('.').every((label) => LDH_LABEL.test(label))) {
    return undefined;
  }
  return hostname;
};

const toCanonicalIp = (text: string): string | undefined => {
  if (isIPv4(text)) return text;
  // A zone ID ("fe80::1%eth0") passes isIPv6() but never appears in URL#hostname.
  if (isIPv6(text) && !text.includes('%')) {
    return new URL(`http://[${text}]/`).hostname.slice(1, -1);
  }
  return undefined;
};

export function parseAllowedHostEntry(
  raw: string,
): ParseAllowedHostEntryResult {
  const text = raw.trim();

  const address = toCanonicalIp(text);
  if (address != null) return { ok: true, entry: { kind: 'ip', address } };

  if (text.startsWith(WILDCARD_PREFIX)) {
    const base = toAsciiHostname(text.slice(WILDCARD_PREFIX.length));
    // Node never matches "*.<one label>" (see design.md, AllowedHosts).
    if (base == null || base.split('.').length < 2) return REJECTED;
    return {
      ok: true,
      entry: { kind: 'wildcard', pattern: `${WILDCARD_PREFIX}${base}` },
    };
  }

  const host = toAsciiHostname(text);
  if (host == null) return REJECTED;
  return { ok: true, entry: { kind: 'host', host } };
}

/** The normalized text of an entry, as stored in the app setting. */
export const formatAllowedHostEntry = (entry: AllowedHostEntry): string => {
  switch (entry.kind) {
    case 'host':
      return entry.host;
    case 'wildcard':
      return entry.pattern;
    case 'ip':
      return entry.address;
  }
};

const toSubjectAltName = (entry: AllowedHostEntry): string =>
  `${entry.kind === 'ip' ? 'IP Address' : 'DNS'}:${formatAllowedHostEntry(entry)}`;

// URL#hostname wraps IPv6 in brackets; Node only matches the bare address.
export const unbracketIPv6 = (hostname: string): string => {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const inner = hostname.slice(1, -1);
    if (isIPv6(inner)) return inner;
  }
  return hostname;
};

/** `hostname` is `URL#hostname` (IPv6 brackets allowed). */
export function isHostAllowed(
  hostname: string,
  entries: readonly AllowedHostEntry[],
): boolean {
  const target = unbracketIPv6(hostname);
  // Matching follows RFC 6125 through Node's certificate name check
  // (see research.md, the RFC 6125 Decision).
  return entries.some((entry) => {
    // checkServerIdentity() reads only `subject` and `subjectaltname`.
    const cert = {
      subject: {},
      subjectaltname: toSubjectAltName(entry),
    } as PeerCertificate;
    return checkServerIdentity(target, cert) === undefined;
  });
}
